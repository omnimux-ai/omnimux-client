import React, { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react';
import { AttachmentCard } from './AttachmentCard.tsx';
import { ClipContextChip } from './ClipContextChip.jsx';
import type { createClipComposer } from './clipComposer.js';
import {
  isMediaAttachment,
  isVideoAttachment,
  normalizeAttachmentPreviewUrl,
  PREVIEW_ATTACHMENT_EVENT,
  resolveAttachmentPreviewTarget,
  resolveMediaThumbMode,
} from './media-detector.ts';
import { Button } from 'dsh-ui-kit/button';
import { getGlobalAttachmentStore } from '@omnimux/client-shared/attachments-store';
import { LIBRARY_STAGE_PROMPT_EVENT, resolveAttachmentAutoPrompt } from '@omnimux/client-shared/library-prompt';
import { getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';
import type { ConversationAttachment, DraftFileUpload } from './types.ts';
import { PromptSlotChips } from './PromptSlotChips.tsx';
import { usePromptSlotEnhancer } from './usePromptSlotEnhancer.ts';
import { ensureStylesInjected } from './trayStyles.ts';
import { useLinkReference, type InsertLinkRequest } from './useLinkReference.ts';
import { detectOffset, type LinkInputState, type LinkKind } from './linkReference.ts';
import { formatAtMentionText } from './clipMentionSource.ts';
import { focusEditorElement } from '@omnimux/client-shared/focus-editor';
import { resolveConversationDropRoot, useDragDrop } from './useDragDrop.ts';
import { useCommentAttachment, removeCommentAttachment } from './useCommentAttachment.ts';
import { useNativeFilesBridge } from './useNativeFilesBridge.js';

import { makeLazyPickersView } from '../lazy-pickers-loader.js';
import type { LinkPopoverCloseReason } from './VideoLinkPopover.tsx';

const VideoLinkPopover = makeLazyPickersView('VideoLinkPopover');
import { DropOverlay } from './DropOverlay.tsx';
import { getGlobalQuickShortcutStore } from '../composer-quick-shortcuts/store.js';
import { buildQuickLinkSlots, quickLinkLabels, quickLinkEntryLabels } from '../composer-quick-shortcuts/links.js';
import { resolveComposerSessionId } from '../composer-quick-shortcuts/session.js';
import { AttachmentPreviewModal, type PreviewTarget } from './AttachmentPreviewModal.tsx';
import { resolveProductPreview } from '@omnimux/client-shared/product-attachment-sync';
import {
  NativeAttachmentCard,
  resolveNativeTitle,
  resolveRetryHandler,
  type NativeAttachmentUpload,
  type NativeComposerAttachment,
} from './NativeAttachmentCard.tsx';

/** 官方 DraftFileUpload：会话草稿里的上传回执（定义收敛于 ./types.ts）。 */
export type { DraftFileUpload };

export interface AttachmentTrayProps {
  attachments?: readonly any[];
  canAcceptDrop?: boolean;
  onAddFiles?: (files: readonly File[]) => void;
  onRemoveAttachment?: (id: string) => void;
  uploads?: Readonly<Record<string, DraftFileUpload>>;
  onRetryFile?: (id: string) => void;
  dropLimits?: { readonly count: number; readonly size: string };
  getSessions?: () => any;
  useInput?: (selector: (state: LinkInputState | undefined) => LinkInputState | undefined) => LinkInputState | undefined;
  insertLinkReference?: InsertLinkRequest;
  clipComposer?: ReturnType<typeof createClipComposer>;
  sessionId?: string;
  session?: { sessionId?: string; id?: string } | null;
  t?: (key: string, vars?: any) => string;
}

function interpolate(template: string, vars?: Record<string, unknown>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (_match, key: string) => {
    const value = vars[key];
    return value === undefined || value === null ? '' : String(value);
  });
}

function translate(
  t: AttachmentTrayProps['t'],
  key: string,
  fallback: string,
  vars?: Record<string, unknown>,
): string {
  if (typeof t === 'function') {
    const result = t(key, vars);
    if (typeof result === 'string' && result && result !== key) return result;
  }
  return interpolate(fallback, vars);
}

function resolvePreviewLabel(
  t: AttachmentTrayProps['t'],
  mediaKind?: PreviewTarget['mediaKind'],
): string {
  switch (mediaKind) {
    case 'video':
      return translate(t, 'attachments.previewVideo', '视频预览');
    case 'audio':
      return translate(t, 'attachments.previewAudio', '音频预览');
    case 'text':
      return translate(t, 'attachments.previewDocument', '文档预览');
    default:
      return translate(t, 'attachments.preview', '图片预览');
  }
}

const LinkIcon = ({ size = 14 }: { size?: number }) => (
  <svg width={size} height={size} viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
    <path d="M10 13a5 5 0 0 0 7.54.54l3-3a5 5 0 0 0-7.07-7.07l-1.72 1.71" />
    <path d="M14 11a5 5 0 0 0-7.54-.54l-3 3a5 5 0 0 0 7.07 7.07l1.71-1.71" />
  </svg>
);


/** 提交桥接等模块复用同一实现；实现在 ./focusEditorElement.ts。 */
export { focusEditorElement };

interface AttachmentTrayRailProps {
  label: string;
  clipComposer?: ReturnType<typeof createClipComposer>;
  clipAnchor?: HTMLElement | null;
  clip?: any;
  clipPinned?: boolean;
  onInsertClipMention?: (ref: string, label: string) => boolean;
  omnimuxAttachments: readonly ConversationAttachment[];
  nativeAttachments: readonly NativeComposerAttachment[];
  onRemoveOmnimux: (id: string) => void;
  onOpenOmnimux: (attachment: ConversationAttachment) => void;
  onRemoveNative: (id: string) => void;
  onOpenNative: (attachment: NativeComposerAttachment) => void;
  uploads?: Readonly<Record<string, DraftFileUpload>>;
  onRetryFile?: (id: string) => void;
  t?: AttachmentTrayProps['t'];
}

const AttachmentTrayRail: React.FC<AttachmentTrayRailProps> = (props) => {
  const {
    label,
    clipComposer,
    clipAnchor,
    clip,
    clipPinned,
    onInsertClipMention,
    omnimuxAttachments,
    nativeAttachments,
    onRemoveOmnimux,
    onOpenOmnimux,
    onRemoveNative,
    onOpenNative,
    uploads,
    onRetryFile,
    t,
  } = props;

  return (
    <div className="omx-attachment-tray" role="list" aria-label={label}>
      {clipComposer && clip && (
        <ClipContextChip
          bridge={clipComposer}
          anchor={clipAnchor}
          clip={clip}
          pinned={clipPinned}
          t={t}
          onInsertMention={onInsertClipMention}
        />
      )}
      {omnimuxAttachments.map((att) => {
        const previewTarget = resolveAttachmentPreviewTarget(att, 'draft');
        const thumbMode = resolveMediaThumbMode(att);
        return isMediaAttachment(att) ? (
          <NativeAttachmentCard
            key={att.id}
            attachment={{
              id: att.id,
              kind: isVideoAttachment(att) ? 'video' : 'image',
              previewUrl: att.previewUrl,
              title: att.title,
              thumbMode: thumbMode === 'video' ? 'video' : 'image',
              duration: att.duration,
            }}
            onOpen={previewTarget ? () => onOpenOmnimux(att) : undefined}
            onRemove={onRemoveOmnimux}
            removeAriaLabel={`移除 ${att.title}`}
          />
        ) : (
          <AttachmentCard
            key={att.id}
            attachment={att}
            onRemove={onRemoveOmnimux}
            onOpen={previewTarget ? onOpenOmnimux : undefined}
            t={t}
          />
        );
      })}
      {nativeAttachments.map((att) => {
        const draft = uploads?.[att.id];
        const upload: NativeAttachmentUpload | undefined = draft
          ? {
            status: draft.status,
            ...(draft.status === 'uploading' ? { loaded: draft.loaded, total: draft.total } : {}),
            ...(draft.status === 'error' ? { message: draft.message } : {}),
          }
          : undefined;
        return (
          <NativeAttachmentCard
            key={`native-${att.id}`}
            attachment={att}
            onOpen={onOpenNative}
            onRemove={onRemoveNative}
            upload={upload}
            onRetry={resolveRetryHandler(upload, onRetryFile)}
            removeAriaLabel={translate(t, 'attachments.removeNative', '移除 {name}', {
              name: resolveNativeTitle(att),
            })}
          />
        );
      })}
    </div>
  );
};

const SHOW_MANUAL_LINK_BUTTON = false;

/** 中枢「把视线带到附件区」事件：跨插件调用方只在拿不到能力时静默跳过。 */
export const REVEAL_ATTACHMENTS_EVENT = 'omnimux:attachments:reveal';
export { PREVIEW_ATTACHMENT_EVENT };
/** 复用既有 omx-att-card--highlight / omx-att-pulse（0.6s 脉冲）的清理余量，总时长 ≤1.2s。 */
const REVEAL_HIGHLIGHT_MS = 900;
/** 附件落库通知与 React 重渲染之间有一拍延迟，首次未命中时补一次。 */
const REVEAL_RETRY_MS = 60;
const REVEAL_HIGHLIGHT_CLASS = 'omx-att-card--highlight';

/** 附件区可视容器。 */
const ATTACHMENT_DOCK_SELECTOR = '[data-omnimux-attachments-dock="true"]';
/** 卡片根节点；带 data 属性的那批由本插件托管，优先级高于原生上传卡片。 */
const ATTACHMENT_CARD_SELECTOR = '.omx-att-card';

export const AttachmentTray: React.FC<AttachmentTrayProps> = (props) => {
  const store = getGlobalAttachmentStore();
  // 会话标识走与输入框快捷方式同一条派生链（`composer-quick-shortcuts/session.js`）：
  // 两侧命中同一行，链接卡槽与技能胶囊才会落到同一个会话上。
  const currentSessionId = resolveComposerSessionId(
    props.session,
    props.sessionId,
    store.getActiveSessionId(),
  );

  const { error: commentError, retry: retryComments } = useCommentAttachment(props, currentSessionId);
  const nativeAttachments: readonly NativeComposerAttachment[] = Array.isArray(props.attachments)
    ? (props.attachments as readonly NativeComposerAttachment[])
    : [];
  const nativeUploads = props.uploads;
  const nativeOnRemove = props.onRemoveAttachment;
  const nativeOnRetry = props.onRetryFile;
  const nativeOnAddFiles = props.onAddFiles;
  const nativeDropLimits = props.dropLimits;
  const canAcceptDrop = Boolean(props.canAcceptDrop) && typeof nativeOnAddFiles === 'function';

  // 向同一插件的其它模块（如灵感库合集）暴露本会话的原生附件入口：
  // 它们要挂的是官方 composer 的草稿文件，不是本插件自建的附件 store。
  useNativeFilesBridge(typeof window === 'undefined' ? undefined : window, {
    sessionId: currentSessionId,
    attachments: nativeAttachments,
    canAcceptDrop,
    onAddFiles: nativeOnAddFiles,
    onRemoveAttachment: nativeOnRemove,
    maxCount: nativeDropLimits?.count ?? null,
  });

  const [preview, setPreview] = useState<PreviewTarget | null>(null);
  const [linkPopover, setLinkPopover] = useState<{ kind: LinkKind; anchor: HTMLElement } | null>(null);
  const inputState = props.useInput?.(value => value);
  const composerAnchorRef = useRef<HTMLSpanElement | null>(null);
  const clipSessionId = resolveComposerSessionId(props.session, props.sessionId, undefined);
  const [clipAnchor, setClipAnchor] = useState<HTMLSpanElement | null>(null);
  useLayoutEffect(() => (
    props.clipComposer && clipAnchor ? props.clipComposer.register(clipAnchor, clipSessionId) : undefined
  ), [props.clipComposer, clipAnchor, clipSessionId]);
  const clipSubscribe = useCallback(
    (notify: () => void) => (props.clipComposer ? props.clipComposer.subscribe(notify) : () => {}),
    [props.clipComposer],
  );
  const clipGetSnapshot = useCallback(
    () => (props.clipComposer ? props.clipComposer.getSnapshot() : null),
    [props.clipComposer],
  );
  const clipSnapshot = useSyncExternalStore(clipSubscribe, clipGetSnapshot, clipGetSnapshot);
  const activeClip = clipSnapshot && clipAnchor && clipSnapshot.anchor === clipAnchor ? clipSnapshot.clip : null;
  const clipPinned = Boolean(activeClip && (clipSnapshot?.pinned === true || activeClip.frozen === true));
  const addLink = useLinkReference(inputState, currentSessionId, props.insertLinkReference, () => {
    focusEditorElement(composerAnchorRef.current?.closest('[data-composer-card]') ?? null);
  });
  useEffect(() => { setLinkPopover(null); }, [currentSessionId]);
  const { slots, activeSlotIndex, selectSlot, replaceSlot } = usePromptSlotEnhancer();

  // 快捷方式带来的链接卡槽与输入框自带的变量槽位**共用同一行**：
  // 卡槽状态来自快捷方式的会话级 Store（删掉胶囊后卡槽仍在，因此可再点），
  // 输入框文本里解析出的同名令牌不再重复成第二个卡槽。
  const quickStore = getGlobalQuickShortcutStore();
  const subscribeQuick = useCallback(
    (notify: () => void) => quickStore.subscribe(currentSessionId, notify),
    [quickStore, currentSessionId],
  );
  const getQuickSnapshot = useCallback(
    () => quickStore.getSnapshot(currentSessionId),
    [quickStore, currentSessionId],
  );
  const quickState = useSyncExternalStore(subscribeQuick, getQuickSnapshot, getQuickSnapshot);

  const quickLabels = quickLinkLabels(props.t);
  const quickEntryLabels = quickLinkEntryLabels(props.t);
  const quickLinkSlots = buildQuickLinkSlots(quickState.links, quickLabels, quickEntryLabels);
  const quickTokens = new Set(quickLinkSlots.map((slot) => slot.raw));
  const derivedSlots = slots.filter((slot) => !quickTokens.has(slot.raw));
  const mergedSlots = quickLinkSlots.length > 0 ? [...quickLinkSlots, ...derivedSlots] : derivedSlots;
  // 合并数组把快捷卡槽排在最前，输入框自带槽位整体后移：按槽位 id 重新定位高亮，
  // 否则索引落在原数组上会高亮到别的槽位。
  const activeSlot = activeSlotIndex === null || activeSlotIndex === undefined
    ? null
    : slots[activeSlotIndex] || null;
  const mergedActiveSlotIndex = activeSlot
    ? mergedSlots.findIndex((slot) => slot.id === activeSlot.id)
    : null;
  const resolvedActiveSlotIndex = mergedActiveSlotIndex === -1 ? null : mergedActiveSlotIndex;
  const handleDroppedFiles = useCallback((files: readonly File[], directories?: ReadonlySet<File>) => {
    if (!files || files.length === 0) return;
    const hasDirs = Boolean(directories && directories.size > 0);
    const hostPaths = typeof window !== 'undefined'
      ? (window as unknown as { __DSH_HOST_PATHS__?: { pathFor?: (file: File) => string } }).__DSH_HOST_PATHS__
      : undefined;
    if (hasDirs && typeof hostPaths?.pathFor === 'function') {
      const regularFiles: File[] = [];
      for (const file of files) {
        if (!directories!.has(file)) {
          regularFiles.push(file);
          continue;
        }
        const rawPath = hostPaths.pathFor(file) || '';
        const normalized = rawPath.trim().replace(/[\\/]+$/u, '');
        if (!normalized) {
          // Delegate unresolved directory entries back to DSH for its standard warning.
          (nativeOnAddFiles as ((f: readonly File[], d?: ReadonlySet<File>) => void) | undefined)?.([file], new Set([file]));
          continue;
        }
        const name = normalized.split(/[\\/]/u).filter(Boolean).at(-1) || file.name || normalized;
        store.addAttachment(currentSessionId, {
          sourcePlugin: 'omnimux',
          kind: 'folder',
          entityId: normalized,
          title: name,
          extension: 'FOLDER',
          relativePath: normalized,
          absolutePath: normalized,
          metadata: { isDirectory: true, localPath: normalized },
        });
      }
      if (regularFiles.length > 0) {
        nativeOnAddFiles?.(regularFiles);
      }
      return;
    }
    (nativeOnAddFiles as ((f: readonly File[], d?: ReadonlySet<File>) => void) | undefined)?.(files, directories);
  }, [nativeOnAddFiles, store, currentSessionId]);
  const [dropScopeEl, setDropScopeEl] = useState<HTMLElement | null>(null);
  const dropScopeRef = useRef<HTMLElement | null>(null);
  useLayoutEffect(() => {
    const resolved = resolveConversationDropRoot(composerAnchorRef.current);
    dropScopeRef.current = resolved;
    setDropScopeEl((prev) => (prev === resolved ? prev : resolved));
  }, [currentSessionId]);
  const getDropScopeElement = useCallback(() => {
    const current = dropScopeRef.current;
    if (current && current.isConnected) return current;
    const resolved = resolveConversationDropRoot(composerAnchorRef.current);
    dropScopeRef.current = resolved;
    setDropScopeEl((prev) => (prev === resolved ? prev : resolved));
    return resolved;
  }, []);
  const dragActive = useDragDrop({
    canAcceptDrop,
    onAddFiles: handleDroppedFiles,
    getScopeElement: getDropScopeElement,
  });

  useEffect(() => {
    ensureStylesInjected();
  }, []);

  // 「把视线带到附件区」：滚动到可见 + 末张卡片一次克制高亮。
  // 由 `__omnimuxComposerActions.revealAttachments()` 派发（其同时聚焦输入框）。
  useEffect(() => {
    if (typeof window === 'undefined') return;

    let highlightTimer: ReturnType<typeof setTimeout> | null = null;
    let retryTimer: ReturnType<typeof setTimeout> | null = null;
    let highlighted: HTMLElement | null = null;

    const clearHighlight = () => {
      if (highlightTimer !== null) {
        clearTimeout(highlightTimer);
        highlightTimer = null;
      }
      if (highlighted) {
        highlighted.classList.remove(REVEAL_HIGHLIGHT_CLASS);
        highlighted = null;
      }
    };

    const highlightLatestCard = (): boolean => {
      const dock = document.querySelector(ATTACHMENT_DOCK_SELECTOR);
      if (!dock) return false;
      try {
        dock.scrollIntoView?.({ block: 'nearest' });
      } catch {
        /* 非可滚动容器忽略 */
      }
      const owned = dock.querySelectorAll<HTMLElement>(`${ATTACHMENT_CARD_SELECTOR}[data-omnimux-attachment-id]`);
      const all = dock.querySelectorAll<HTMLElement>(ATTACHMENT_CARD_SELECTOR);
      const pool = owned.length > 0 ? owned : all;
      if (pool.length === 0) return false;

      clearHighlight();
      highlighted = pool[pool.length - 1];
      highlighted.classList.add(REVEAL_HIGHLIGHT_CLASS);
      highlightTimer = setTimeout(clearHighlight, REVEAL_HIGHLIGHT_MS);
      return true;
    };

    const handleReveal = () => {
      // 先给出即时反馈（导轨里已有卡片时就是它）。
      highlightLatestCard();
      // 再补一次确认：附件落库通知与 React 重渲染之间有一拍延迟，首帧的「末张」可能还是上一张，
      // 补读一次让高亮落到刚落库的新卡片上；已有待执行的重试则不重复排程。
      if (retryTimer !== null) return;
      retryTimer = setTimeout(() => {
        retryTimer = null;
        highlightLatestCard();
      }, REVEAL_RETRY_MS);
    };

    window.addEventListener(REVEAL_ATTACHMENTS_EVENT, handleReveal);
    return () => {
      window.removeEventListener(REVEAL_ATTACHMENTS_EVENT, handleReveal);
      if (retryTimer !== null) {
        clearTimeout(retryTimer);
        retryTimer = null;
      }
      clearHighlight();
    };
  }, []);

  useEffect(() => {
    store.setActiveSessionId(currentSessionId);
    store.claimPendingAttachments(currentSessionId);
  }, [store, currentSessionId]);

  const subscribe = useCallback(
    (callback: () => void) => store.subscribe(currentSessionId, callback),
    [store, currentSessionId],
  );

  const getSnapshot = useCallback(
    () => store.getSnapshot(currentSessionId),
    [store, currentSessionId],
  );

  const omnimuxAttachments = useSyncExternalStore(subscribe, getSnapshot, () => []);

  const prevSessionIdRef = useRef<string>(currentSessionId);
  useEffect(() => {
    if (prevSessionIdRef.current !== currentSessionId) {
      prevSessionIdRef.current = currentSessionId;
      setPreview(null);
    }
  }, [currentSessionId]);

  useEffect(() => {
    if (!preview || preview.source === 'submitted') return;
    const stillOmnimux = omnimuxAttachments.some((item) =>
      preview.attachmentId
        ? item.id === preview.attachmentId
        : Boolean(preview.src) && normalizeAttachmentPreviewUrl(item.previewUrl) === preview.src,
    );
    const stillNative = nativeAttachments.some((item) =>
      preview.attachmentId
        ? item.id === preview.attachmentId
        : Boolean(preview.src) && normalizeAttachmentPreviewUrl(item.previewUrl) === preview.src,
    );
    if (!stillOmnimux && !stillNative) {
      setPreview(null);
    }
  }, [omnimuxAttachments, nativeAttachments, preview]);

  const tryOpenFullscreenImage = useCallback((target: PreviewTarget | null, source = 'attachment'): boolean => {
    if (!target || (target.mediaKind !== 'image' && target.mediaKind !== 'video') || !target.src) return false;
    const hasSideMeta = Boolean(
      (target.details && target.details.length > 0)
      || target.textContent
      || (target.fileList && target.fileList.length > 0)
      || target.audioSrc,
    );
    if (hasSideMeta) return false;
    const mvStore = getGlobalMediaViewerStore();
    if (typeof mvStore.hasFullscreenHost !== 'function' || !mvStore.hasFullscreenHost()) return false;
    return mvStore.openFullscreenPreview({
      item: {
        id: target.attachmentId ? `att-${target.attachmentId}` : `att-src-${target.src}`,
        url: target.src,
        type: target.mediaKind === 'video' ? 'video' : 'image',
        status: 'completed',
        title: target.alt || (target.mediaKind === 'video' ? '视频' : '图片'),
        ...(currentSessionId ? { sessionId: currentSessionId } : {}),
      },
      source,
      sessionId: currentSessionId || null,
    });
  }, [currentSessionId]);

  useEffect(() => {
    if (typeof window === 'undefined') return undefined;
    const handleExternalPreview = (event: Event) => {
      const detail = (event as CustomEvent<{ target?: PreviewTarget; sessionId?: string }>).detail;
      if (!detail?.target) return;
      if (detail.sessionId && currentSessionId && detail.sessionId !== currentSessionId) {
        return;
      }
      if (tryOpenFullscreenImage(detail.target, 'chat-attachment')) {
        return;
      }
      setPreview(detail.target);
    };
    window.addEventListener(PREVIEW_ATTACHMENT_EVENT, handleExternalPreview);
    return () => window.removeEventListener(PREVIEW_ATTACHMENT_EVENT, handleExternalPreview);
  }, [currentSessionId, tryOpenFullscreenImage]);

  const handleClosePopover = useCallback((reason?: LinkPopoverCloseReason) => {
    setLinkPopover(null);
    if (reason === 'cancel') {
      focusEditorElement(composerAnchorRef.current?.closest('[data-composer-card]') ?? null);
    }
  }, []);

  const handleRemoveOmnimux = useCallback(
    (attachmentId: string) => {
      const removed = (store.getSnapshot(currentSessionId) || []).find((att) => att.id === attachmentId);
      store.removeAttachment(currentSessionId, attachmentId);
      const autoPrompt = resolveAttachmentAutoPrompt(removed);
      if (!autoPrompt || typeof window === 'undefined' || typeof window.CustomEvent !== 'function') {
        return;
      }
      const remaining = store.getSnapshot(currentSessionId) || [];
      if (remaining.some((att) => resolveAttachmentAutoPrompt(att) === autoPrompt)) {
        return;
      }
      const explicitSessionId = currentSessionId && currentSessionId !== 'default' ? currentSessionId : undefined;
      window.dispatchEvent(new window.CustomEvent(LIBRARY_STAGE_PROMPT_EVENT, {
        detail: { prompt: autoPrompt, sessionId: explicitSessionId, mode: 'remove' },
        cancelable: true,
      }));
    },
    [store, currentSessionId],
  );

  const handleOpenOmnimux = useCallback((attachment: ConversationAttachment) => {
    const target = resolveAttachmentPreviewTarget(attachment, 'draft');
    if (!target) return;
    if (tryOpenFullscreenImage(target, 'composer-attachment')) return;
    setPreview(target);
  }, [tryOpenFullscreenImage]);

  const handleOpenNative = useCallback((attachment: NativeComposerAttachment) => {
    const normalized = normalizeAttachmentPreviewUrl(attachment.previewUrl);
    if (!normalized) return;
    const isVideo =
      attachment.thumbMode === 'video' ||
      attachment.kind === 'video' ||
      resolveMediaThumbMode({
        kind: attachment.kind,
        previewUrl: normalized,
        duration: attachment.duration,
      }) === 'video';
    const target: PreviewTarget = {
      src: normalized,
      alt: resolveNativeTitle(attachment),
      mediaKind: isVideo ? 'video' : 'image',
      attachmentId: attachment.id,
      source: 'draft',
    };
    if (tryOpenFullscreenImage(target, 'composer-native-attachment')) return;
    setPreview(target);
  }, [tryOpenFullscreenImage]);

  const handleRemoveNative = useCallback((id: string) => {
    if (typeof nativeOnRemove === 'function') {
      nativeOnRemove(id);
      removeCommentAttachment(currentSessionId, id);
    }
  }, [nativeOnRemove, currentSessionId]);

  const closePreview = useCallback(() => {
    setPreview(null);
  }, []);

  const handleAddProductAttachment = useCallback(
    (product: any) => {
      if (!product) return;
      const previewUrl = resolveProductPreview(product);
      const cover = product.cover;
      const relativePath = (cover && typeof cover === 'object' && cover.real_path) || `products/${product.id}.json`;

      store.addAttachment(currentSessionId, {
        sourcePlugin: 'omnimux-products',
        kind: 'product',
        entityId: product.id || String(Date.now()),
        title: product.name || product.title || '产品',
        extension: 'JSON',
        relativePath,
        previewUrl,
        metadata: {
          product: {
            id: product.id,
            name: product.name,
            price: product.price,
            sku: product.sku,
            brand: product.brand,
            description: product.description,
            selling_points: product.selling_points,
            features: product.features,
            target_audience: product.target_audience,
          },
        },
      });
    },
    [store, currentSessionId],
  );

  const hasClip = Boolean(props.clipComposer && activeClip);
  const hasOmnimux = Boolean(omnimuxAttachments && omnimuxAttachments.length > 0);
  const hasNative = nativeAttachments.length > 0;
  const hasRailContent = hasClip || hasOmnimux || hasNative;

  const railLabel = translate(props.t, 'attachments.rail', '会话关联附件导轨');
  const dropTitle = canAcceptDrop
    ? translate(props.t, 'attachments.dropTitle', '将文件或文件夹拖放到此处')
    : translate(props.t, 'attachments.dropBlocked', '当前无法添加文件');
  const dropDesc = canAcceptDrop && nativeDropLimits
    ? translate(props.t, 'attachments.dropDesc', '最多 {count} 张，单张不超过 {size}', nativeDropLimits)
    : '';

  const insertClipMention = useCallback(
    (ref: string, label: string) => {
      if (!inputState || !props.insertLinkReference || !['plain', 'claimed'].includes(inputState.phase)) {
        return false;
      }
      const end = detectOffset(inputState, inputState.draft.length);
      if (end === null) return false;
      return props.insertLinkReference({
        reference: {
          source: 'clip',
          ref,
          label,
          appearance: 'file',
          clipboardText: formatAtMentionText(label),
        } as any,
        span: { start: end, end, draftRev: inputState.draftRev },
      }) === true;
    },
    [inputState, props.insertLinkReference],
  );

  return (
    <>
      {/* 聚焦仅返回此托盘所属的输入框，不跨会话查找。 */}
      <span ref={composerAnchorRef} hidden aria-hidden="true" data-omx-composer-anchor="true" />
      {props.clipComposer && <span ref={setClipAnchor} hidden aria-hidden="true" />}
      <DropOverlay
        active={dragActive}
        title={dropTitle}
        description={dropDesc}
        disabled={!canAcceptDrop}
        container={dropScopeEl}
      />
      {commentError && <div role="alert">{commentError}<Button onClick={retryComments}>重试评论附件</Button></div>}
      {linkPopover && <VideoLinkPopover
        isOpen anchor={linkPopover.anchor} kind={linkPopover.kind}
        onClose={handleClosePopover}
        onConfirm={url => addLink(linkPopover.kind, url)}
        t={props.t}
      />}
      <PromptSlotChips
        slots={mergedSlots}
        activeSlotIndex={resolvedActiveSlotIndex}
        onSelectSlot={(slot) => {
          const index = Array.isArray(slots) ? slots.findIndex((item) => item.id === slot.id) : -1;
          selectSlot(slot, index);
        }}
        onReplaceSlot={replaceSlot}
        onAddFiles={nativeOnAddFiles}
        onAddProductAttachment={handleAddProductAttachment}
        onOpenLink={(kind, anchor) => setLinkPopover({ kind, anchor })}
        onAddLink={addLink}
        t={props.t}
      />
      {(SHOW_MANUAL_LINK_BUTTON || hasRailContent) && (
        <div className="omx-attachment-dock" data-omnimux-attachments-dock="true">
          {SHOW_MANUAL_LINK_BUTTON && (
            <div className="omx-video-token-action-row">
              <button /* exempt-ui01: 链接插入按钮 */
                type="button"
                className="omx-btn-insert-link"
                onClick={event => setLinkPopover({ kind: 'video', anchor: event.currentTarget })}
                title="点击在输入框光标位置插入链接"
              >
                <LinkIcon size={14} />
                <span>插入链接</span>
              </button>
            </div>
          )}
          {hasRailContent && (
            <AttachmentTrayRail
              label={railLabel}
              clipComposer={props.clipComposer}
              clipAnchor={clipAnchor}
              clip={activeClip}
              clipPinned={clipPinned}
              onInsertClipMention={props.insertLinkReference ? insertClipMention : undefined}
              omnimuxAttachments={omnimuxAttachments}
              nativeAttachments={nativeAttachments}
              onRemoveOmnimux={handleRemoveOmnimux}
              onOpenOmnimux={handleOpenOmnimux}
              onRemoveNative={handleRemoveNative}
              onOpenNative={handleOpenNative}
              uploads={nativeUploads}
              onRetryFile={nativeOnRetry}
              t={props.t}
            />
          )}
        </div>
      )}
      <AttachmentPreviewModal
        preview={preview}
        onClose={closePreview}
        previewLabel={resolvePreviewLabel(props.t, preview?.mediaKind)}
        closeLabel={translate(props.t, 'attachments.closePreview', '关闭预览')}
        errorLabel={translate(props.t, 'attachments.previewFailed', '无法加载预览内容')}
        truncatedLabel={translate(props.t, 'attachments.previewTruncated', '内容过长，仅展示前 128 KB')}
        filesLabel={translate(props.t, 'attachments.previewFiles', '包含文件')}
      />
    </>
  );
};
