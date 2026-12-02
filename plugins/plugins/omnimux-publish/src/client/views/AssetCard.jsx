import React, { useEffect, useState } from 'react'
import { Badge } from 'dsh-ui-kit'
import { displayStatus, statusText } from '../status-display.js'
import { mediaContentUrl } from '../api.js'
import { pickThumbnailId } from '../card-thumbnail.js'
import { IconImageType, IconVideoType, IconTikTokMusic } from '../icons/cards.js'
import { RowActionMenu } from './RowActionMenu.jsx'

/**
 * 现代资产卡片组件 (AssetCard)
 * 严格对齐 spec-ui-client-v2.4.md: 112px 封面高度、七态（含 `sent_to_inbox`）中文 Pill、平台状态点。
 * @param {{
 *   t: (key: string, vars?: Record<string, unknown>) => string,
 *   record: Record<string, unknown>,
 *   isSelected: boolean,
 *   isBatchMode: boolean,
 *   onToggleSelect: (id: string) => void,
 *   onOpen: (record: Record<string, unknown>) => void,
 *   onEdit: (record: Record<string, unknown>) => void,
 *   onDelete: (record: Record<string, unknown>) => void,
 *   onRetry: (record: Record<string, unknown>) => void,
 * }} props
 */
export function AssetCard({
  t,
  record,
  isSelected,
  isBatchMode,
  onToggleSelect,
  onOpen,
  onEdit,
  onDelete,
  onRetry,
}) {
  const id = String(record.id)
  const status = displayStatus(record)
  const statusLabel = statusText(status, t)
  const isDraft = record.status === 'draft' || status === 'draft'
  const isVideo = record.type === 'video'
  const title = String(record.title || record.description || id)
  const dateStr = record.submitted_at || record.updated_at || record.created_at || '-'

  // 封面缩略图：优先显式封面，图文类型用首图兜底；都没有则回退矢量类型图标。
  const thumbId = pickThumbnailId(record)
  const [thumbFailed, setThumbFailed] = useState(false)
  useEffect(() => { setThumbFailed(false) }, [thumbId])

  const subtasks = Array.isArray(record.subtasks) ? record.subtasks : []
  const platforms = isDraft
    ? ['draft']
    : subtasks.map((st) => ({ platform: st.platform || 'unknown', status: st.status }))

  const handleClick = () => {
    if (isBatchMode) {
      onToggleSelect(id)
    } else {
      if (isDraft) onEdit(record)
      else onOpen(record)
    }
  }

  return (
    <div
      className={`omnimux-publish-asset-card ${isSelected ? 'selected' : ''}`}
      onClick={handleClick}
    >
      {/* 112px 封面区 */}
      <div className="omnimux-publish-card-cover">
        {thumbId && !thumbFailed ? (
          <img
            className="omnimux-publish-card-thumb-img"
            src={mediaContentUrl(thumbId)}
            alt=""
            loading="lazy"
            onError={() => setThumbFailed(true)}
          />
        ) : (
          <span className="omnimux-publish-card-thumb-icon" aria-hidden="true">
            {isVideo ? <IconVideoType size={28} /> : <IconImageType size={28} />}
          </span>
        )}
        <Badge variant="neutral" size="sm" className="omnimux-publish-card-type-badge">
          {isVideo ? t('type.video') : t('type.image')}
        </Badge>
        {isBatchMode ? (
          <div className="omnimux-publish-card-checkbox" onClick={(e) => e.stopPropagation()}>
            <input
              type="checkbox"
              checked={isSelected}
              onChange={() => onToggleSelect(id)}
              aria-label={t('action.selectRow', { title })}
            />
          </div>
        ) : null}
      </div>

      {/* 内容信息区 */}
      <div className="omnimux-publish-card-body">
        <div className="omnimux-publish-card-title-row">
          <span className="omnimux-publish-card-title" title={title}>
            {title}
          </span>
          <div onClick={(e) => e.stopPropagation()}>
            <RowActionMenu
              t={t}
              record={record}
              onView={onOpen}
              onEdit={onEdit}
              onDelete={onDelete}
              onRetry={onRetry}
            />
          </div>
        </div>

        <div className="omnimux-publish-card-meta">
          <span>{dateStr.slice(0, 10)}</span>
          <span>
            {subtasks.length > 0
              ? t(subtasks.length === 1 ? 'records.channels.one' : 'records.channels', { count: subtasks.length })
              : ''}
          </span>
        </div>

        {/* 底部平台与状态 Pill */}
        <div className="omnimux-publish-card-footer">
          <div className="omnimux-publish-platforms-cluster">
            {platforms.length > 0 ? (
              platforms.map((pObj, idx) => {
                const p = typeof pObj === 'string' ? pObj : pObj.platform
                const st = typeof pObj === 'string' ? 'draft' : pObj.status
                return (
                  <span key={idx} className={`omnimux-publish-plat-tag ${p}`} title={`${p} (${st})`}>
                    {p === 'tiktok' ? (
                      <IconTikTokMusic size={12} />
                    ) : p === 'xiaohongshu' || p === 'xhs' ? (
                      '小'
                    ) : p === 'wechat_channels' || p === 'sph' ? (
                      '视'
                    ) : (
                      p.slice(0, 1).toUpperCase()
                    )}
                    <span className={`omnimux-publish-plat-dot ${st}`} />
                  </span>
                )
              })
            ) : (
              <span className="omnimux-publish-muted">-</span>
            )}
          </div>
          <span className={`omnimux-publish-status-pill ${status}`}>
            {statusLabel}
          </span>
        </div>
      </div>
    </div>
  )
}
