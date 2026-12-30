/**
 * CanvasPageHeader.tsx — 画布左上角创作页管理组件。
 *
 * 语义：
 * 1. 工作区 = 当前项目物理目录 (Directory / Project)
 * 2. 创作页 = 项目内的独立画布页面 (Page)，支持切换、重命名与新建全新页面。
 *
 * 优化特性：
 * - 移除不必要的顶层标题行，展开直奔页面列表；
 * - 悬停单项右侧浮现编辑铅笔图标，点击就地内联重命名（支持回车/失焦确认）；
 * - 限制列表最大显示高度，超过时优雅滚动；
 * - 强化新建与切换流水线，保证即时生成新画布并零闪烁平滑切换。
 */

import React, { memo, useState, useEffect, useRef, useCallback } from 'react';
import { Layers, ChevronDown, Check, Plus, Pencil, Trash2 } from 'lucide-react';
import {
  fetchProjectPages,
  createProjectPage,
  setActiveProjectPage,
  renameProjectPage,
  deleteProjectPage,
  fetchTrashSettings,
  type ProjectPageDto,
} from '../../bridge/apiClient';
import { stopToolbarNativeEvent } from './toolbarPointerGuard';
import { useCanvasDismissLayer } from '../utils/canvasDismissLayer.ts';
import { createPageRenameTracker } from './pageRenameTracker.ts';
import { CustomModal, toast } from '../../ui';

function formatRetentionLabel(days: number): string {
  if (days === 0) return '永不自动清理';
  return `${days} 天后自动彻底删除`;
}

export interface CanvasPageHeaderProps {
  workspaceId: string | null;
  sessionId?: string;
  onSwitchWorkspaceId?: (newWorkspaceId: string) => void;
}

export const CanvasPageHeader: React.FC<CanvasPageHeaderProps> = memo(({
  workspaceId,
  sessionId,
  onSwitchWorkspaceId,
}) => {
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [pages, setPages] = useState<ProjectPageDto[]>([]);
  const [activePageId, setActivePageId] = useState<string>('page-default');
  const [editingPageId, setEditingPageId] = useState<string | null>(null);
  const [editingTitle, setEditingTitle] = useState<string>('');
  const [pendingDeletePage, setPendingDeletePage] = useState<ProjectPageDto | null>(null);
  const [deleting, setDeleting] = useState(false);
  const [retentionDays, setRetentionDays] = useState<number>(30);

  const popoverRef = useRef<HTMLDivElement>(null);
  const capsuleRef = useRef<HTMLDivElement>(null);
  const renameInputRef = useRef<HTMLInputElement>(null);
  const renameTrackerRef = useRef(createPageRenameTracker());

  // 1. 根据当前 workspaceId 与 sessionId 获取项目与创作页列表
  const loadPages = useCallback(async () => {
    if (!workspaceId) return;
    try {
      const res = await fetchProjectPages(workspaceId, sessionId);
      if (res.ok && res.body && Array.isArray(res.body.pages) && res.body.pages.length > 0) {
        renameTrackerRef.current.seed(res.body.pages);
        setPages(res.body.pages);
        const matched = res.body.pages.find((p) => p.canvasWorkspaceId === workspaceId);
        if (matched) {
          setActivePageId(matched.id);
        } else if (res.body.activePageId) {
          setActivePageId(res.body.activePageId);
        }
      } else if (!res.ok) {
        toast.error('加载创作页列表失败，请重试');
      }
    } catch {
      toast.error('加载创作页列表失败，请重试');
    }
  }, [workspaceId, sessionId]);

  useEffect(() => {
    void loadPages();
  }, [loadPages]);

  // 重命名输入框自动聚焦
  useEffect(() => {
    if (editingPageId && renameInputRef.current) {
      renameInputRef.current.focus();
      renameInputRef.current.select();
    }
  }, [editingPageId]);

  // 点击外部 / Escape 自动关闭（编辑页名时 Escape 先取消重命名，不穿透到画布）
  useCanvasDismissLayer({
    open: isOpen,
    containsTarget: (target) => Boolean(
      popoverRef.current?.contains(target) || capsuleRef.current?.contains(target),
    ),
    shouldHandleEscape: () => editingPageId === null,
    onDismiss: () => {
      setIsOpen(false);
      setEditingPageId(null);
    },
  });

  const activePage = pages.find((p) => p.id === activePageId) || pages[0];
  const displayTitle = activePage?.title || '创作页 1';

  // 2. 切换页面
  const handleSelectPage = async (page: ProjectPageDto) => {
    if (editingPageId) return;
    if (page.id === activePageId) {
      setIsOpen(false);
      return;
    }
    setIsOpen(false);
    if (!workspaceId) return;

    const prevActivePageId = activePageId;
    try {
      setActivePageId(page.id);
      const res = await setActiveProjectPage(workspaceId, page.id, sessionId);
      if (!res.ok) {
        setActivePageId(prevActivePageId);
        toast.error('切换创作页失败，请重试');
        return;
      }
      const targetWs = res.body?.canvasWorkspaceId ? res.body.canvasWorkspaceId : page.canvasWorkspaceId;
      if (targetWs && onSwitchWorkspaceId) {
        onSwitchWorkspaceId(targetWs);
      }
    } catch {
      setActivePageId(prevActivePageId);
      toast.error('切换创作页失败，请重试');
    }
  };

  // 3. 开始重命名
  const handleStartRename = (e: React.MouseEvent, page: ProjectPageDto) => {
    e.stopPropagation();
    setEditingPageId(page.id);
    setEditingTitle(page.title);
  };

  // 4. 提交重命名
  const handleCommitRename = async (pageId: string) => {
    const trimmed = editingTitle.trim();
    setEditingPageId(null);
    if (!trimmed || !workspaceId) return;

    const prevTitle = pages.find((p) => p.id === pageId)?.title;
    if (prevTitle === trimmed) return;

    const reqSeq = renameTrackerRef.current.begin(pageId, prevTitle);

    // 先乐观更新本地；仅最新一次重命名失败时回滚到服务器最近一次确认标题
    setPages((prev) =>
      prev.map((p) => (p.id === pageId ? { ...p, title: trimmed } : p)),
    );

    try {
      const res = await renameProjectPage(workspaceId, pageId, trimmed);
      if (res && res.ok === false) {
        const rollback = renameTrackerRef.current.rollbackIfLatest(pageId, reqSeq);
        if (rollback.shouldRollback) {
          if (rollback.confirmedTitle !== undefined) {
            const restoredTitle = rollback.confirmedTitle;
            setPages((prev) => prev.map((p) => (p.id === pageId ? { ...p, title: restoredTitle } : p)));
          }
          toast.error('重命名失败，已恢复原名称');
        }
      } else {
        const committed = renameTrackerRef.current.commitSuccess(pageId, reqSeq, trimmed);
        if (committed.shouldApplyTitle && committed.title !== undefined) {
          const committedTitle = committed.title;
          setPages((prev) => prev.map((p) => (p.id === pageId ? { ...p, title: committedTitle } : p)));
        }
      }
    } catch {
      const rollback = renameTrackerRef.current.rollbackIfLatest(pageId, reqSeq);
      if (rollback.shouldRollback) {
        if (rollback.confirmedTitle !== undefined) {
          const restoredTitle = rollback.confirmedTitle;
          setPages((prev) => prev.map((p) => (p.id === pageId ? { ...p, title: restoredTitle } : p)));
        }
        toast.error('重命名失败，已恢复原名称');
      }
    }
  };

  // 5. 新建创作页
  const handleCreateNewPage = async (e: React.MouseEvent) => {
    e.stopPropagation();
    if (!workspaceId || loading) return;
    setLoading(true);
    try {
      const nextIndex = pages.length + 1;
      const newTitle = `创作页 ${nextIndex}`;
      const res = await createProjectPage(workspaceId, newTitle, sessionId);

      if (res.ok && res.body) {
        const newWsId = res.body.workspace?.id || res.body.page?.canvasWorkspaceId;
        const newPage: ProjectPageDto = res.body.page || {
          id: newWsId || `page-${nextIndex}`,
          title: newTitle,
          canvasWorkspaceId: newWsId,
          createdAt: new Date().toISOString(),
        };

        const resBody = res.body as unknown as { pages?: ProjectPageDto[] };
        const updatedPages = resBody?.pages && Array.isArray(resBody.pages)
          ? resBody.pages
          : [...pages, newPage];

        setPages(updatedPages);
        renameTrackerRef.current.recordPages(updatedPages);
        setActivePageId(newPage.id);
        setIsOpen(false);

        if (newWsId && onSwitchWorkspaceId) {
          onSwitchWorkspaceId(newWsId);
        }
      } else {
        toast.error('新建创作页失败，请重试');
      }
    } catch {
      toast.error('新建创作页失败，请重试');
    } finally {
      setLoading(false);
    }
  };

  // 6. 打开删除确认弹窗（至少保留一个创作页）
  const handleRequestDelete = (e: React.MouseEvent, page: ProjectPageDto) => {
    e.stopPropagation();
    if (pages.length <= 1) return;
    setIsOpen(false);
    setEditingPageId(null);
    setPendingDeletePage(page);
    void fetchTrashSettings()
      .then((res) => {
        const days = res.body?.settings?.retentionDays;
        if (res.ok && typeof days === 'number' && [0, 7, 14, 30, 90].includes(days)) {
          setRetentionDays(days);
        }
      })
      .catch(() => {
        // Keep current retention label when settings lookup fails transiently.
      });
  };

  // 7. 确认移入垃圾箱
  const handleConfirmDelete = async () => {
    if (!workspaceId || !pendingDeletePage || deleting) return;
    const target = pendingDeletePage;
    setDeleting(true);
    try {
      const res = await deleteProjectPage(workspaceId, target.id, sessionId);
      if (!res.ok) {
        const errCode = (res.body as { error?: string } | undefined)?.error;
        toast.error(errCode === 'cannot-delete-last-page' ? '至少保留一个创作页' : '移入垃圾箱失败，请重试');
        return;
      }
      const nextPages = Array.isArray(res.body?.project?.pages)
        ? res.body.project.pages
        : pages.filter((p) => p.id !== target.id);
      setPages(nextPages);
      renameTrackerRef.current.recordPages(nextPages);
      setPendingDeletePage(null);
      const nextWsId = res.body?.nextWorkspaceId || res.body?.nextPage?.canvasWorkspaceId || nextPages[0]?.canvasWorkspaceId;
      const nextActiveId = res.body?.nextPage?.id || nextPages[0]?.id;
      if (target.id === activePageId || target.canvasWorkspaceId === workspaceId) {
        if (nextActiveId) setActivePageId(nextActiveId);
        if (nextWsId && onSwitchWorkspaceId) onSwitchWorkspaceId(nextWsId);
      }
      toast.success('已移入垃圾箱，可在资产库本地垃圾箱中还原');
    } catch {
      toast.error('移入垃圾箱失败，请重试');
    } finally {
      setDeleting(false);
    }
  };

  return (
    <div
      className="wf-page-header-controls nodrag nopan"
      data-open={isOpen ? 'true' : undefined}
      onPointerDown={stopToolbarNativeEvent}
      onMouseDown={stopToolbarNativeEvent}
    >
      {/* 顶部左侧胶囊：展示当前页面名称 + 悬停更多下拉按钮 */}
      <div
        ref={capsuleRef}
        className="wf-page-header-capsule"
        title="点击切换或新建创作页"
        onClick={() => {
          setIsOpen((prev) => {
            const next = !prev;
            if (next) void loadPages();
            return next;
          });
          setEditingPageId(null);
        }}
      >
        <Layers size={14} style={{ color: 'var(--dsw-alias-label-secondary)', flexShrink: 0 }} />
        <span className="wf-page-header-title">{displayTitle}</span>
        <span className="wf-page-header-more-btn">
          <ChevronDown size={13} />
        </span>
      </div>

      {/* 下拉 Popover 菜单 */}
      {isOpen && (
        <div ref={popoverRef} className="wf-page-dropdown-popover">
          {/* 页面列表直接展示，限高滚动 */}
          <div className="wf-page-dropdown-list">
            {(pages.length > 0 ? pages : [{ id: 'page-default', title: displayTitle, canvasWorkspaceId: workspaceId || '', createdAt: new Date().toISOString() }]).map((p) => {
              const isCurrent = p.id === activePageId;
              const isEditing = p.id === editingPageId;

              return (
                <div
                  key={p.id}
                  className={`wf-page-dropdown-item ${isCurrent ? 'wf-page-dropdown-item--active' : ''}`}
                  onClick={() => void handleSelectPage(p)}
                >
                  {isEditing ? (
                    <input
                      ref={renameInputRef}
                      className="wf-page-rename-input"
                      value={editingTitle}
                      onChange={(e) => setEditingTitle(e.target.value)}
                      onKeyDown={(e) => {
                        e.stopPropagation();
                        if (e.key === 'Enter') void handleCommitRename(p.id);
                        if (e.key === 'Escape') setEditingPageId(null);
                      }}
                      onBlur={() => void handleCommitRename(p.id)}
                      onClick={(e) => e.stopPropagation()}
                    />
                  ) : (
                    <span className="wf-page-dropdown-item-title" title={p.title}>
                      {p.title}
                    </span>
                  )}

                  <div className="wf-page-dropdown-item-actions">
                    {/* 悬停编辑铅笔图标 */}
                    {!isEditing && (
                      <button /* exempt-ui01: 创作页重命名图标按钮 */
                        type="button"
                        className="wf-page-edit-btn"
                        title="重命名"
                        aria-label={`重命名 ${p.title}`}
                        onClick={(e) => handleStartRename(e, p)}
                      >
                        <Pencil size={11} />
                      </button>
                    )}
                    {/* 悬停删除图标（仅剩一页时禁用） */}
                    {!isEditing && (
                      <button /* exempt-ui01: 创作页移入垃圾箱图标按钮 */
                        type="button"
                        className="wf-page-delete-btn"
                        title={pages.length <= 1 ? '至少保留一个创作页' : '移入垃圾箱'}
                        aria-label={pages.length <= 1 ? '至少保留一个创作页' : `删除 ${p.title}`}
                        disabled={pages.length <= 1}
                        aria-disabled={pages.length <= 1 ? 'true' : undefined}
                        onClick={(e) => handleRequestDelete(e, p)}
                      >
                        <Trash2 size={11} />
                      </button>
                    )}
                    {/* 选中打勾图标 */}
                    {isCurrent && !isEditing && (
                      <Check size={13} style={{ color: 'var(--dsw-alias-brand-primary, var(--wb-accent, #4176E6))', flexShrink: 0 }} />
                    )}
                  </div>
                </div>
              );
            })}
          </div>

          {/* 底部「新建创作页」操作项 */}
          <div className="wf-page-dropdown-footer">
            <button /* exempt-ui01: 创作页下拉菜单底部新建按钮 */
              type="button"
              className="wf-page-dropdown-create-btn"
              disabled={loading}
              onClick={handleCreateNewPage}
            >
              <Plus size={13} />
              <span>{loading ? '正在新建…' : '新建创作页'}</span>
            </button>
          </div>
        </div>
      )}

      <CustomModal
        open={Boolean(pendingDeletePage)}
        onCancel={() => { if (!deleting) setPendingDeletePage(null); }}
        title="移入垃圾箱"
        width={400}
        footer={(
          <>
            <button
              type="button"
              className="wf-modal-btn wf-modal-btn--secondary"
              disabled={deleting}
              onClick={() => setPendingDeletePage(null)}
            >
              取消
            </button>
            <button
              type="button"
              className="wf-modal-btn wf-modal-btn--danger"
              disabled={deleting}
              onClick={() => void handleConfirmDelete()}
            >
              {deleting ? '移入中…' : '移入垃圾箱'}
            </button>
          </>
        )}
      >
        <p className="wf-modal-desc" style={{ margin: 0, lineHeight: 1.6 }}>
          确认将创作页「{pendingDeletePage?.title}」移入垃圾箱？
          移入后可在「资产库 / 本地 / 垃圾箱」中随时还原，当前策略为{formatRetentionLabel(retentionDays)}。
        </p>
      </CustomModal>
    </div>
  );
});

CanvasPageHeader.displayName = 'CanvasPageHeader';
