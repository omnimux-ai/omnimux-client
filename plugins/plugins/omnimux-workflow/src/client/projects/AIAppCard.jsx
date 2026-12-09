/**
 * 「项目」页「AI应用」分类的卡片。
 *
 * 复用组件库 `MediaCard`（整卡点击 + 标题行右侧 titleActions 槽 + 封面）与官方 primitives
 * 的 `Menu`（带 portal / 键盘导航），不新增自造卡片皮肤，也不手写菜单键盘逻辑。
 *
 * 两类条目共用这张卡：
 * - 用户已发布应用：可打开、可编辑、可删除（`titleActions` 菜单）；
 * - 官方内置应用（`isBuiltin`）：只读出厂内容，只可打开，不提供菜单。
 */
import React, { useCallback, useEffect, useState } from 'react'
import { Badge, IconButton, IconEditOutline16, IconEllipsisOutline16, IconTrashOutline16, MediaCard } from 'dsh-ui-kit'
import {
  Menu,
} from '@deepseek-ai/dsh-client-ui-primitives'
import { appCategoryLabelKey } from './appLibrary.js'
import { injectWorkflowStyles } from '../styles.js'

/**
 * @param {{
 *   app: { appId: string, name: string, category: string, coverUrl: string, isBuiltin?: boolean },
 *   t: (key: string) => string,
 *   onOpen: (app: object) => void,
 *   onEdit: (app: object) => void,
 *   onDelete: (app: object) => void,
 * }} props
 */
export function AIAppCard({ app, t, onOpen, onEdit, onDelete }) {
  const [menuOpen, setMenuOpen] = useState(false)
  const isBuiltin = app?.isBuiltin === true

  useEffect(() => {
    injectWorkflowStyles()
  }, [])

  const handleToggle = useCallback((event) => {
    event.stopPropagation()
    setMenuOpen((open) => !open)
  }, [])

  const handleClose = useCallback((event) => {
    event?.stopPropagation?.()
    setMenuOpen(false)
  }, [])

  const handleSelect = useCallback((id) => {
    setMenuOpen(false)
    if (id === 'edit') onEdit(app)
    else if (id === 'delete') onDelete(app)
  }, [app, onDelete, onEdit])

  const items = [
    { id: 'edit', label: t('projects.appEdit'), icon: <IconEditOutline16 /> },
    { id: 'delete', label: t('projects.appDelete'), icon: <IconTrashOutline16 />, danger: true },
  ]

  // 内置应用不挂「更多」菜单：出厂内容不在本页管理（删除/编辑只对用户发布的应用成立）。
  const titleActions = isBuiltin ? undefined : (
    <Menu
      open={menuOpen}
      portal
      dense
      align="end"
      items={items}
      onSelect={handleSelect}
      onClose={handleClose}
      anchor={(
        <IconButton
          variant="ghost"
          size="xs"
          className="omnimux-workflow-app-card-more"
          aria-label={t('projects.appMore')}
          aria-haspopup="menu"
          aria-expanded={menuOpen}
          onClick={handleToggle}
        >
          <IconEllipsisOutline16 />
        </IconButton>
      )}
    />
  )

  return (
    <MediaCard
      className="omnimux-workflow-app-card"
      data-menu-open={menuOpen ? 'true' : undefined}
      title={app.name}
      subtitle={t(appCategoryLabelKey(app.category))}
      coverUrl={app.coverUrl || undefined}
      badge={isBuiltin ? <Badge variant="neutral" size="sm">{t('projects.appBuiltinBadge')}</Badge> : undefined}
      onClick={() => onOpen(app)}
      titleActions={titleActions}
    />
  )
}
