import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import { Button, EmptyState } from 'dsh-ui-kit'
import { CheckIcon, CopyIcon, ChatIcon, PlayIcon, AudioIcon, PlusIcon, GridIcon } from './icons.jsx'
import { listArtifacts, artifactPreviewUrl, createAsset } from './api.js'
import { ASSETS_CHANGED_EVENT, subscribeAssetsChanged } from './assets-events.js'
import { formatRelative, formatBytes, clampUtf16Safe } from './format.js'
import { addMediaToConversation } from './add-to-chat.js'
import { detectMediaKind, inferAssetExtension } from './media-classify.js'
import {
  GENERATION_SOURCES,
  GENERATION_TYPES,
  resolveArtifactSource,
  getSourceBadgeText,
} from './generations-helpers.js'

export {
  GENERATION_SOURCES,
  GENERATION_TYPES,
  resolveArtifactSource,
  getSourceBadgeText,
}

/**
 * 二级分类与格式胶囊导航组件。
 * 挂载在顶层 FilterBar 正下方，与本地/产品库保持同构的吸附与左对齐排版。
 *
 * @param {{
 *   t: (key: string) => string,
 *   filterSource: string,
 *   onSourceChange: (source: string) => void,
 *   filterType: string,
 *   onTypeChange: (type: string) => void,
 * }} props
 */
export function GenerationsCategoryNav(props) {
  const {
    t,
    filterSource = 'all',
    onSourceChange,
    filterType = 'all',
    onTypeChange,
  } = props

  return (
    <div className="omnimux-assets-local-nav" role="group" aria-label={t('generations.nav.label') || '生成素材分类'}>
      <div className="omnimux-assets-local-nav-row">
        {GENERATION_SOURCES.map((item) => {
          const label = t(item.labelKey) || item.defaultLabel
          return (
            <Button
              key={item.id}
              variant="ghost"
              size="sm"
              className="omnimux-assets-cloud-chip"
              aria-pressed={filterSource === item.id ? 'true' : 'false'}
              onClick={() => onSourceChange?.(item.id)}
            >
              {label}
            </Button>
          )
        })}

        <div className="omnimux-generations-nav-divider" role="separator" />

        {GENERATION_TYPES.map((item) => {
          const label = t(item.labelKey) || item.defaultLabel
          return (
            <Button
              key={item.id}
              variant="ghost"
              size="sm"
              className="omnimux-assets-cloud-chip"
              aria-pressed={filterType === item.id ? 'true' : 'false'}
              onClick={() => onTypeChange?.(item.id)}
            >
              {label}
            </Button>
          )
        })}
      </div>
    </div>
  )
}

/**
 * 单个生成物卡片组件
 * 采用 16:10 横版托盘式展台（contain 内圆角完整呈现）与轻量化无框底栏。
 */
export function GenerationCard({
  artifact,
  t,
  onPreview,
  onCopied,
  isCopied,
  onPromote,
  isPromoted,
  isPromoting,
  onAddToCanvas,
  isCanvasAdded,
}) {
  const sourceKey = resolveArtifactSource(artifact)
  const sourceLabel = getSourceBadgeText(sourceKey, t)
  const preview = artifactPreviewUrl(artifact.id)
  const isVideo = artifact.type === 'video'
  const isAudio = artifact.type === 'audio'

  const handleCopy = (e) => {
    e.stopPropagation()
    const cite = `@产物/${artifact.title || artifact.id}`
    try {
      navigator.clipboard.writeText(cite)
      onCopied?.(artifact.id)
    } catch {
      // ignore
    }
  }

  const handleAddToChat = (e) => {
    e.stopPropagation()
    addMediaToConversation({
      id: artifact.id,
      title: artifact.title,
      type: artifact.type,
      mime: artifact.mime,
      previewUrl: preview,
      mediaUrl: preview,
    })
  }

  const handleCardClick = () => {
    if (typeof onPreview === 'function') {
      onPreview({
        id: artifact.id,
        title: artifact.title,
        type: artifact.type,
        kind: detectMediaKind(artifact),
        extension: inferAssetExtension({ relative_path: artifact.content_ref, name: artifact.title }, artifact.title),
        mime: artifact.mime,
        previewUrl: preview,
        mediaUrl: preview,
        pathInfo: artifact.content_ref || '',
        size: artifact.size,
        source: artifact.source,
        onPromote: () => onPromote?.(artifact),
        isPromoted,
        onAddToCanvas: () => onAddToCanvas?.(artifact),
        isCanvasAdded,
      })
    }
  }

  return (
    <div
      className="omnimux-assets-card omnimux-assets-card--tray omnimux-generation-card omnimux-assets-focusable"
      role="button"
      tabIndex={0}
      aria-label={artifact.title}
      onClick={handleCardClick}
      onKeyDown={(e) => {
        if (e.target !== e.currentTarget) return
        if (e.key === 'Enter' || e.key === ' ') {
          e.preventDefault()
          handleCardClick()
        }
      }}
    >
      <div className="omnimux-assets-card-thumb omnimux-generation-card-thumb">
        {isVideo ? (
          <>
            <video
              src={preview}
              muted
              playsInline
              preload="metadata"
              className="omnimux-assets-card-video omnimux-generation-video-preview"
            />
            <div className="omnimux-generation-play-badge" aria-hidden="true">
              <PlayIcon size={13} />
            </div>
          </>
        ) : isAudio ? (
          <div className="omnimux-generation-audio-placeholder">
            <AudioIcon size={22} />
            <span>{artifact.title || t('generations.audioFallback') || '音频素材'}</span>
          </div>
        ) : (
          <img
            src={preview}
            alt={artifact.title}
            loading="lazy"
            className="omnimux-assets-card-media omnimux-generation-image-thumb"
            onError={(e) => {
              e.currentTarget.style.display = 'none'
            }}
          />
        )}
        <span className={`omnimux-generation-badge omnimux-generation-badge-${sourceKey}`}>
          {sourceLabel}
        </span>
      </div>

      <div className="omnimux-generation-card-meta">
        <h4 className="omnimux-generation-card-title" title={artifact.title}>
          {artifact.title || t('generations.untitled') || '未命名生成物'}
        </h4>
        <div className="omnimux-generation-card-footer">
          <span className="omnimux-generation-time">
            {formatRelative(artifact.created_at)}
          </span>
          <div
            className="omnimux-generation-actions"
            onClick={(e) => e.stopPropagation()}
            onKeyDown={(e) => e.stopPropagation()}
          >
            <Button
              variant="ghost"
              size="sm"
              className="omnimux-generation-action-btn"
              aria-label={isCopied ? t('generations.copied') : t('generations.copyCite')}
              title={isCopied ? t('generations.copied') : t('generations.copyCite')}
              onClick={handleCopy}
            >
              {isCopied ? <CheckIcon /> : <CopyIcon />}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="omnimux-generation-action-btn"
              aria-label={t('generations.addToChat') || '加入对话'}
              title={t('generations.addToChat') || '加入对话'}
              onClick={handleAddToChat}
            >
              <ChatIcon />
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="omnimux-generation-action-btn"
              disabled={isPromoted || isPromoting}
              loading={isPromoting}
              aria-label={isPromoted ? (t('generations.promoted') || '已是资产') : (t('generations.promote') || '设为资产')}
              title={isPromoted ? (t('generations.promoted') || '已是资产') : (t('generations.promote') || '设为资产')}
              onClick={(e) => {
                e.stopPropagation()
                onPromote?.(artifact)
              }}
            >
              {isPromoted ? <CheckIcon /> : <PlusIcon />}
            </Button>
            <Button
              variant="ghost"
              size="sm"
              className="omnimux-generation-action-btn"
              aria-label={isCanvasAdded ? (t('generations.addedToCanvas') || '已发送至画布') : (t('generations.addToCanvas') || '放入画布')}
              title={isCanvasAdded ? (t('generations.addedToCanvas') || '已发送至画布') : (t('generations.addToCanvas') || '放入画布')}
              onClick={(e) => {
                e.stopPropagation()
                onAddToCanvas?.(artifact)
              }}
            >
              <GridIcon />
            </Button>
          </div>
        </div>
      </div>
    </div>
  )
}

const toSafeDisplayString = (value) => {
  if (typeof value !== 'string') return value
  return typeof value.toWellFormed === 'function' ? value.toWellFormed() : value
}

const isWellFormedString = (value) => typeof value === 'string' && value.isWellFormed()
const isOptionalPlainString = (value) => value == null || typeof value === 'string'

function isValidArtifactRow(item) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return false
  if (!isWellFormedString(item.id) || item.id.trim() === '') return false
  if (!isOptionalPlainString(item.title)) return false
  if (!isOptionalPlainString(item.type)) return false
  if (!isOptionalPlainString(item.mime)) return false
  if (item.created_at != null && typeof item.created_at !== 'string' && !(typeof item.created_at === 'number' && Number.isFinite(item.created_at))) return false
  if (item.size != null && !(typeof item.size === 'number' && Number.isFinite(item.size))) return false
  if (item.promoted != null && typeof item.promoted !== 'boolean') return false
  if (item.source != null) {
    if (typeof item.source !== 'object' || Array.isArray(item.source)) return false
    if (!isOptionalPlainString(item.source.agent)) return false
    if (!isOptionalPlainString(item.source.model)) return false
    if (!isOptionalPlainString(item.source.run_id)) return false
    if (!isOptionalPlainString(item.source.channel)) return false
  }
  return true
}

function sanitizeArtifactRow(item) {
  return {
    ...item,
    title: toSafeDisplayString(item.title),
    type: toSafeDisplayString(item.type),
    mime: toSafeDisplayString(item.mime),
    ...(item.source != null
      ? {
          source: {
            ...item.source,
            agent: toSafeDisplayString(item.source.agent),
            model: toSafeDisplayString(item.source.model),
            run_id: toSafeDisplayString(item.source.run_id),
            channel: toSafeDisplayString(item.source.channel),
          },
        }
      : {}),
  }
}

/**
 * 生成物标签页主视图组件
 *
 * @param {{
 *   t: (key: string) => string,
 *   open?: boolean,
 *   query?: string,
 *   filterSource?: string,
 *   filterType?: string,
 *   onPreview?: (item: object) => void,
 * }} props
 */
export function GenerationsView(props) {
  const {
    t,
    open = true,
    query = '',
    filterSource = 'all',
    filterType = 'all',
    onPreview,
    promotedIds: externalPromotedIds,
    onPromotedIdsChange,
    promotingIds: externalPromotingIds,
    onPromotingIdsChange,
    promoteVersionRef: externalPromoteVersionRef,
    promotedAtVersionRef: externalPromotedAtVersionRef,
    inFlightPromoteIdsRef: externalInFlightPromoteIdsRef,
  } = props

  const [artifacts, setArtifacts] = useState([])
  const [loading, setLoading] = useState(false)
  const [loadError, setLoadError] = useState('')
  const [promoteError, setPromoteError] = useState('')
  const [copiedId, setCopiedId] = useState(null)
  const [localPromotedIds, setLocalPromotedIds] = useState(() => new Set())
  const promotedIds = externalPromotedIds ?? localPromotedIds
  const hasExternalPromotedState = typeof onPromotedIdsChange === 'function'
  const setPromotedIds = useCallback((updater) => {
    const apply = (prev) => {
      const base = prev instanceof Set ? prev : new Set()
      return typeof updater === 'function' ? updater(base) : (updater instanceof Set ? updater : new Set(updater))
    }
    if (typeof onPromotedIdsChange === 'function') {
      onPromotedIdsChange(apply)
    } else {
      setLocalPromotedIds(apply)
    }
  }, [onPromotedIdsChange])
  const [localPromotingIds, setLocalPromotingIds] = useState(() => new Set())
  const promotingIds = externalPromotingIds ?? localPromotingIds
  const hasExternalPromotingState = typeof onPromotingIdsChange === 'function'
  const setPromotingIds = useCallback((updater) => {
    const apply = (prev) => {
      const base = prev instanceof Set ? prev : new Set()
      return typeof updater === 'function' ? updater(base) : (updater instanceof Set ? updater : new Set(updater))
    }
    if (typeof onPromotingIdsChange === 'function') {
      onPromotingIdsChange(apply)
    } else {
      setLocalPromotingIds(apply)
    }
  }, [onPromotingIdsChange])
  const [canvasAddedIds, setCanvasAddedIds] = useState(() => new Set())
  const localPromoteVersionRef = useRef(0)
  const localPromotedAtVersionRef = useRef(new Map())
  const localInFlightPromoteIdsRef = useRef(new Set())
  const promoteVersionRef = externalPromoteVersionRef ?? localPromoteVersionRef
  const promotedAtVersionRef = externalPromotedAtVersionRef ?? localPromotedAtVersionRef
  const inFlightPromoteIdsRef = externalInFlightPromoteIdsRef ?? localInFlightPromoteIdsRef
  const promoteErrorTimerRef = useRef(null)
  const copiedTimerRef = useRef(null)
  const loadSeqRef = useRef(0)
  const externalChangeVersionRef = useRef(0)
  const loadingRef = useRef(false)
  const openRef = useRef(Boolean(open))
  openRef.current = Boolean(open)
  const pendingExternalRefreshRef = useRef(false)
  const mountedRef = useRef(true)

  useEffect(() => {
    mountedRef.current = true
    return () => {
      mountedRef.current = false
      loadSeqRef.current += 1
      loadingRef.current = false
      pendingExternalRefreshRef.current = false
      if (promoteErrorTimerRef.current) {
        clearTimeout(promoteErrorTimerRef.current)
        promoteErrorTimerRef.current = null
      }
      if (copiedTimerRef.current) {
        clearTimeout(copiedTimerRef.current)
        copiedTimerRef.current = null
      }
    }
  }, [])

  const showPromoteError = useCallback((message) => {
    if (!mountedRef.current) return
    setPromoteError(message)
    if (promoteErrorTimerRef.current) clearTimeout(promoteErrorTimerRef.current)
    promoteErrorTimerRef.current = setTimeout(() => {
      promoteErrorTimerRef.current = null
      if (mountedRef.current) setPromoteError('')
    }, 4000)
  }, [])

  const handlePromote = useCallback(async (artifact) => {
    if (!mountedRef.current || !artifact?.id || promotedIds.has(artifact.id) || promotingIds.has(artifact.id) || inFlightPromoteIdsRef.current.has(artifact.id)) return
    if (promoteErrorTimerRef.current) {
      clearTimeout(promoteErrorTimerRef.current)
      promoteErrorTimerRef.current = null
    }
    setPromoteError('')
    inFlightPromoteIdsRef.current.add(artifact.id)
    setPromotingIds((prev) => new Set([...prev, artifact.id]))
    const startedExternalVer = externalChangeVersionRef.current
    try {
      const rawTitle = String(artifact.title || '')
      const safeName = clampUtf16Safe(rawTitle.replace(/[/\u0000-\u001f]+/g, ' ').replace(/\s+/g, ' ').trim(), 40).trim()
        || clampUtf16Safe(String(artifact.id).replace(/[/\u0000-\u001f]+/g, ' ').trim(), 40).trim()
      const res = await createAsset({
        name: safeName,
        type: 'custom',
        description: clampUtf16Safe(rawTitle, 4000),
        tags: [artifact.source?.model || 'generations'],
        files: [],
        artifact_id: artifact.id,
      })
      if (res?.ok) {
        const changedExternally = externalChangeVersionRef.current !== startedExternalVer
        if (changedExternally) {
          if (mountedRef.current && openRef.current) {
            if (loadingRef.current) {
              pendingExternalRefreshRef.current = true
            } else {
              void loadData()
            }
          }
        } else if (hasExternalPromotedState || mountedRef.current) {
          promoteVersionRef.current += 1
          promotedAtVersionRef.current.set(artifact.id, promoteVersionRef.current)
          setPromotedIds((prev) => new Set([...prev, artifact.id]))
        }
      } else if (mountedRef.current) {
        showPromoteError(String(res?.body?.message || res?.body?.error || t('generations.promoteFailed')))
      }
    } catch (err) {
      if (mountedRef.current) {
        showPromoteError(err instanceof Error && err.message ? err.message : t('generations.promoteFailed'))
      }
    } finally {
      inFlightPromoteIdsRef.current.delete(artifact.id)
      if (hasExternalPromotingState || mountedRef.current) {
        setPromotingIds((prev) => {
          const next = new Set(prev)
          next.delete(artifact.id)
          return next
        })
      }
    }
  }, [
    hasExternalPromotedState,
    hasExternalPromotingState,
    inFlightPromoteIdsRef,
    promotedAtVersionRef,
    promotedIds,
    promoteVersionRef,
    promotingIds,
    setPromotedIds,
    setPromotingIds,
    showPromoteError,
    t,
  ])

  const handleAddToCanvas = useCallback((artifact) => {
    if (!artifact?.id) return
    window.dispatchEvent(
      new CustomEvent('omnimux-workflow:add-media', {
        detail: {
          id: artifact.id,
          title: artifact.title,
          url: artifactPreviewUrl(artifact.id),
          type: artifact.type,
        },
      })
    )
    setCanvasAddedIds((prev) => new Set([...prev, artifact.id]))
  }, [])

  const loadData = useCallback(async () => {
    if (!mountedRef.current) return
    const reqSeq = ++loadSeqRef.current
    setLoadError('')
    const fetchVersion = promoteVersionRef.current
    try {
      loadingRef.current = true
      setLoading(true)
      const res = await listArtifacts()
      if (!mountedRef.current || loadSeqRef.current !== reqSeq) return
      const rawList = res?.body?.artifacts
      if (res?.ok && Array.isArray(rawList) && rawList.every(isValidArtifactRow)) {
        const list = rawList.map(sanitizeArtifactRow)
        setArtifacts(list)
        if (list.some((art) => typeof art?.promoted === 'boolean')) {
          setPromotedIds(() => {
            const next = new Set(list.filter((art) => art?.promoted === true && art?.id).map((art) => art.id))
            for (const [id, ver] of promotedAtVersionRef.current.entries()) {
              if (ver > fetchVersion) next.add(id)
            }
            return next
          })
        }
      } else {
        setLoadError(String(res?.body?.message || res?.body?.error || t('generations.loadFailed')))
      }
    } catch (err) {
      if (!mountedRef.current || loadSeqRef.current !== reqSeq) return
      setLoadError(err instanceof Error && err.message ? err.message : t('generations.loadFailed'))
    } finally {
      if (mountedRef.current && loadSeqRef.current === reqSeq) {
        loadingRef.current = false
        setLoading(false)
        if (openRef.current && pendingExternalRefreshRef.current) {
          pendingExternalRefreshRef.current = false
          void loadData()
        }
      }
    }
  }, [promotedAtVersionRef, promoteVersionRef, setPromotedIds, t])

  useEffect(() => {
    if (open) {
      loadData()
    }
  }, [open, loadData])

  useEffect(() => {
    if (!open) {
      pendingExternalRefreshRef.current = false
      return undefined
    }
    const handleAssetsChanged = () => {
      if (!mountedRef.current || !openRef.current) return
      externalChangeVersionRef.current += 1
      if (loadingRef.current) {
        pendingExternalRefreshRef.current = true
        return
      }
      void loadData()
    }
    const hubEvents = typeof window !== 'undefined' ? window.__omnimuxHubEvents : undefined
    const unsubHub = hubEvents?.subscribe?.('*', (ev) => {
      if (ev?.type === ASSETS_CHANGED_EVENT) handleAssetsChanged()
    })
    const unsubWindow = subscribeAssetsChanged({ handler: handleAssetsChanged })
    return () => {
      pendingExternalRefreshRef.current = false
      unsubWindow()
      if (typeof unsubHub === 'function') unsubHub()
    }
  }, [open, loadData])

  // 综合过滤（来源 + 格式 + 搜索词）
  const visibleArtifacts = useMemo(() => {
    const q = query.trim().toLowerCase()
    return artifacts.filter((art) => {
      // 来源过滤
      if (filterSource !== 'all') {
        const s = resolveArtifactSource(art)
        if (s !== filterSource) return false
      }
      // 格式过滤
      if (filterType !== 'all') {
        if (art.type !== filterType) return false
      }
      // 关键词过滤
      if (q !== '') {
        const title = String(art.title || '').toLowerCase()
        const agent = String(art.source?.agent || '').toLowerCase()
        const model = String(art.source?.model || '').toLowerCase()
        if (!title.includes(q) && !agent.includes(q) && !model.includes(q)) {
          return false
        }
      }
      return true
    })
  }, [artifacts, filterSource, filterType, query])

  const handleCopied = (id) => {
    if (!mountedRef.current) return
    setCopiedId(id)
    if (copiedTimerRef.current) clearTimeout(copiedTimerRef.current)
    copiedTimerRef.current = setTimeout(() => {
      copiedTimerRef.current = null
      if (mountedRef.current) setCopiedId(null)
    }, 2000)
  }

  if (loading && artifacts.length === 0) {
    return (
      <div className="omnimux-generations-container" aria-busy="true" aria-label={t('generations.loading')}>
        <div className="omnimux-assets-grid omnimux-generations-grid">
          {Array.from({ length: 6 }, (_, index) => (
            <div key={index} className="omnimux-generation-card omnimux-generations-skeleton-card" aria-hidden="true">
              <div className="omnimux-generations-skeleton-thumb" />
              <div className="omnimux-generations-skeleton-line" />
            </div>
          ))}
        </div>
      </div>
    )
  }

  if (loadError && artifacts.length === 0) {
    return (
      <div className="omnimux-generations-error-box" role="alert">
        <p>{loadError}</p>
        <Button variant="outline" size="sm" onClick={() => { void loadData() }}>
          {t('generations.retry')}
        </Button>
      </div>
    )
  }

  if (artifacts.length === 0 && !loading) {
    return (
      <div className="omnimux-assets-empty-wrap">
        <EmptyState
          title={t('generations.empty.title') || '暂无生成的素材'}
          description={t('generations.empty.desc') || '来自智能体助手、独立生图与创作画布的生成物将自动收敛到这里。'}
        />
      </div>
    )
  }

  return (
    <div className="omnimux-generations-container">
      {promoteError ? <div className="omnimux-generations-toast" role="alert">{promoteError}</div> : null}
      {loadError ? (
        <div className="omnimux-generations-refresh-error" role="alert">
          <p>{loadError}</p>
          <Button variant="outline" size="sm" onClick={() => { void loadData() }}>
            {t('generations.retry')}
          </Button>
        </div>
      ) : null}
      {visibleArtifacts.length === 0 && !loading ? (
        <div className="omnimux-assets-empty-wrap">
          <EmptyState
            title={t('generations.empty.search') || '未找到匹配的生成素材'}
            description={t('generations.empty.searchDesc') || '换个提示词或关键词试试。'}
          />
        </div>
      ) : (
        <div className="omnimux-assets-grid omnimux-generations-grid">
          {visibleArtifacts.map((artifact) => (
            <GenerationCard
              key={artifact.id}
              artifact={artifact}
              t={t}
              onPreview={onPreview}
              onCopied={handleCopied}
              isCopied={copiedId === artifact.id}
              onPromote={handlePromote}
              isPromoted={promotedIds.has(artifact.id)}
              isPromoting={promotingIds.has(artifact.id)}
              onAddToCanvas={handleAddToCanvas}
              isCanvasAdded={canvasAddedIds.has(artifact.id)}
            />
          ))}
        </div>
      )}
    </div>
  )
}
