import { useEffect, useRef, useState } from 'react';

export interface UseDragDropOptions {
  canAcceptDrop: boolean;
  onAddFiles?: (files: readonly File[], directories?: ReadonlySet<File>) => void;
  getScopeElement?: () => HTMLElement | null;
}

export interface DragHandlerContext {
  canAcceptDrop: boolean;
  onAddFiles?: (files: readonly File[], directories?: ReadonlySet<File>) => void;
  getScopeElement?: () => HTMLElement | null;
  setDragActive: (active: boolean) => void;
  getDepth: () => number;
  setDepth: (val: number) => void;
}

/**
 * Surfaces that always supersede the Conversation column's file drop zone,
 * including docked rightbar tabs, detached floating dockkit panes, shell
 * overlays, and modal dialogs.
 */
export const NON_CONVERSATION_DROP_SELECTOR = [
  '[data-rightbar-col]',
  '[data-sidebar-right-session]',
  '[data-dockkit-float]',
  '[data-shell-overlay]',
  '[role="dialog"][aria-modal="true"]',
].join(', ');

/**
 * Identify directory entries in a drop payload; a directory's File object is
 * otherwise indistinguishable from a 0-byte regular file.
 */
export function extractDroppedDirectories(
  dataTransfer: DataTransfer,
  files: readonly File[],
): Set<File> {
  const directories = new Set<File>();
  if (!dataTransfer.items) return directories;
  let fileIndex = 0;
  for (const item of Array.from(dataTransfer.items)) {
    if (item.kind !== 'file') continue;
    const file = files[fileIndex++];
    if (typeof item.webkitGetAsEntry !== 'function') continue;
    if (item.webkitGetAsEntry()?.isDirectory !== true) continue;
    if (file !== undefined) directories.add(file);
  }
  return directories;
}

function extractFilesTransfer(event: DragEvent): DataTransfer | null {
  const dataTransfer = event.dataTransfer;
  if (!dataTransfer || !dataTransfer.types) {
    return null;
  }
  const hasFiles = Array.from(dataTransfer.types).includes('Files');
  return hasFiles ? dataTransfer : null;
}

function isLeftViewport(event: DragEvent, win: Window | undefined): boolean {
  if (!win) return false;
  const { clientX, clientY } = event;
  const leftOrTop = clientX <= 0 || clientY <= 0;
  const rightOrBottom = clientX >= win.innerWidth || clientY >= win.innerHeight;
  return leftOrTop || rightOrBottom;
}

function isRootDocumentTarget(target: EventTarget | null, doc: Document | undefined): boolean {
  if (!doc) return false;
  return target === doc.documentElement || target === doc.body;
}

/**
 * Resolve the Conversation column container that owns the mounted composer.
 * Prefers the `[data-phase]` wrapper around `[data-conversation-content]` so
 * the scoped drop overlay covers the header, transcript, and composer seat.
 */
export function resolveConversationDropRoot(
  anchor: Element | null | undefined,
): HTMLElement | null {
  if (!anchor || typeof anchor.closest !== 'function') return null;
  const content = anchor.closest('[data-conversation-content]');
  if (content) {
    const parent = content.parentElement;
    if (parent && typeof parent.hasAttribute === 'function' && parent.hasAttribute('data-phase')) {
      return parent;
    }
    return content as HTMLElement;
  }
  return anchor.closest('[data-conversation-root], [data-phase], [data-composer-card]') as HTMLElement | null;
}

export function isBlockedByModal(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  if (!doc) return false;
  return doc.querySelector('[role="dialog"][aria-modal="true"]') !== null;
}

export function isRightbarFullscreen(doc: Document | undefined = typeof document === 'undefined' ? undefined : document): boolean {
  if (!doc) return false;
  if (doc.querySelector('[data-rightbar-fullscreen]') !== null) return true;
  const openFullscreenPanels = doc.querySelectorAll('[data-sidebar-right-panel="fullscreen"][data-sidebar-right-open]');
  for (const panel of Array.from(openFullscreenPanels)) {
    if (typeof panel.closest !== 'function' || panel.closest('[hidden]') === null) {
      return true;
    }
  }
  return false;
}

/**
 * Determine whether a file drag event belongs to the Conversation column.
 * Excludes the leftmost navigation sidebar (outside `scopeElement`), rightbar
 * workbench tabs, floating dockkit panes, shell overlays, fullscreen rightbar,
 * and modal dialogs.
 */
export function isConversationDropTarget(
  target: EventTarget | null,
  scopeElement: Element | null | undefined,
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): boolean {
  if (!target || typeof (target as Element).closest !== 'function') return false;
  if (isBlockedByModal(doc) || isRightbarFullscreen(doc)) return false;
  const element = target as Element;
  if (element.closest(NON_CONVERSATION_DROP_SELECTOR) !== null) return false;
  if (scopeElement) {
    if (typeof scopeElement.closest === 'function' && scopeElement.closest('[hidden]') !== null) {
      return false;
    }
    return scopeElement.contains(element);
  }
  if (scopeElement === null) return false;
  return element.closest('[data-conversation-content], [data-conversation-root], [data-composer-card]') !== null;
}

function resolveScope(ctx: DragHandlerContext): HTMLElement | null | undefined {
  return typeof ctx.getScopeElement === 'function' ? ctx.getScopeElement() : undefined;
}

function resetDrag(ctx: DragHandlerContext): void {
  ctx.setDepth(0);
  ctx.setDragActive(false);
}

function handleDragEnter(event: DragEvent, ctx: DragHandlerContext, doc: Document): void {
  const transfer = extractFilesTransfer(event);
  if (!transfer) return;
  if (!isConversationDropTarget(event.target, resolveScope(ctx), doc)) {
    resetDrag(ctx);
    return;
  }
  event.preventDefault();
  ctx.setDepth(ctx.getDepth() + 1);
  ctx.setDragActive(true);
}

function handleDragOver(event: DragEvent, ctx: DragHandlerContext, doc: Document): void {
  const transfer = extractFilesTransfer(event);
  if (!transfer) return;
  if (!isConversationDropTarget(event.target, resolveScope(ctx), doc)) {
    resetDrag(ctx);
    return;
  }
  event.preventDefault();
  transfer.dropEffect = ctx.canAcceptDrop ? 'copy' : 'none';
  if (ctx.getDepth() === 0) ctx.setDepth(1);
  ctx.setDragActive(true);
}

function isOutsideScopeBounds(event: DragEvent, scope: Element | null | undefined): boolean {
  if (!scope || typeof scope.getBoundingClientRect !== 'function') return false;
  const rect = scope.getBoundingClientRect();
  if (rect.width <= 0 || rect.height <= 0) return false;
  const { clientX, clientY } = event;
  return clientX < rect.left || clientX > rect.right || clientY < rect.top || clientY > rect.bottom;
}

function handleDragLeave(
  event: DragEvent,
  ctx: DragHandlerContext,
  win: Window | undefined,
  doc: Document,
): void {
  const transfer = extractFilesTransfer(event);
  if (!transfer) return;
  const scope = resolveScope(ctx);
  if (event.relatedTarget !== null && !isConversationDropTarget(event.relatedTarget, scope, doc)) {
    resetDrag(ctx);
    return;
  }
  if (
    event.relatedTarget === null
    && (event.target === scope
      || isRootDocumentTarget(event.target, doc)
      || isLeftViewport(event, win)
      || isOutsideScopeBounds(event, scope))
  ) {
    resetDrag(ctx);
    return;
  }
  const nextDepth = Math.max(0, ctx.getDepth() - 1);
  ctx.setDepth(nextDepth);
  if (nextDepth === 0) {
    ctx.setDragActive(false);
  }
}

function handleDrop(event: DragEvent, ctx: DragHandlerContext, doc: Document): void {
  const transfer = extractFilesTransfer(event);
  if (!transfer) return;
  resetDrag(ctx);
  if (event.defaultPrevented || !isConversationDropTarget(event.target, resolveScope(ctx), doc)) {
    return;
  }
  event.preventDefault();
  if (ctx.canAcceptDrop && typeof ctx.onAddFiles === 'function') {
    const files = [...transfer.files];
    const directories = extractDroppedDirectories(transfer, files);
    ctx.onAddFiles(files, directories.size > 0 ? directories : undefined);
  }
}

export function attachDragEventListeners(
  ctx: DragHandlerContext,
  win: Window | undefined = typeof window === 'undefined' ? undefined : window,
  doc: Document | undefined = typeof document === 'undefined' ? undefined : document,
): () => void {
  if (!doc) return () => {};
  const onCaptureDrop = (e: DragEvent) => {
    if (!extractFilesTransfer(e)) return;
    resetDrag(ctx);
  };
  const onEnter = (e: DragEvent) => handleDragEnter(e, ctx, doc);
  const onOver = (e: DragEvent) => handleDragOver(e, ctx, doc);
  const onLeave = (e: DragEvent) => handleDragLeave(e, ctx, win, doc);
  const onDrop = (e: DragEvent) => handleDrop(e, ctx, doc);
  const onSilentOver = (e: DragEvent) => {
    const transfer = extractFilesTransfer(e);
    if (!transfer || e.defaultPrevented) return;
    e.preventDefault();
    transfer.dropEffect = 'none';
  };
  const onSilentDrop = (e: DragEvent) => {
    const transfer = extractFilesTransfer(e);
    if (!transfer || e.defaultPrevented) return;
    e.preventDefault();
  };
  const onReset = () => resetDrag(ctx);
  const onKeyDown = (e: KeyboardEvent) => {
    if (e.key === 'Escape') resetDrag(ctx);
  };

  doc.addEventListener('dragenter', onEnter);
  doc.addEventListener('dragover', onOver);
  doc.addEventListener('dragleave', onLeave);
  doc.addEventListener('drop', onDrop);

  if (win) {
    // Capture-phase drop clears the overlay even when rightbar handlers call stopPropagation().
    win.addEventListener('drop', onCaptureDrop, true);
    // Bubble-phase fallback blocks Chromium/Electron from navigating to unclaimed OS files.
    win.addEventListener('dragover', onSilentOver);
    win.addEventListener('drop', onSilentDrop);
    win.addEventListener('dragend', onReset);
    win.addEventListener('blur', onReset);
    win.addEventListener('keydown', onKeyDown);
  }

  return () => {
    doc.removeEventListener('dragenter', onEnter);
    doc.removeEventListener('dragover', onOver);
    doc.removeEventListener('dragleave', onLeave);
    doc.removeEventListener('drop', onDrop);
    if (win) {
      win.removeEventListener('drop', onCaptureDrop, true);
      win.removeEventListener('dragover', onSilentOver);
      win.removeEventListener('drop', onSilentDrop);
      win.removeEventListener('dragend', onReset);
      win.removeEventListener('blur', onReset);
      win.removeEventListener('keydown', onKeyDown);
    }
  };
}

export function useDragDrop(options: UseDragDropOptions): boolean {
  const { canAcceptDrop, onAddFiles, getScopeElement } = options;
  const [dragActive, setDragActive] = useState(false);
  const dragDepth = useRef(0);
  const scopeGetterRef = useRef(getScopeElement);
  scopeGetterRef.current = getScopeElement;

  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    const getDepth = () => dragDepth.current;
    const setDepth = (val: number) => {
      dragDepth.current = val;
    };
    const ctx: DragHandlerContext = {
      canAcceptDrop,
      onAddFiles,
      getScopeElement: () => (typeof scopeGetterRef.current === 'function' ? scopeGetterRef.current() : undefined),
      setDragActive,
      getDepth,
      setDepth,
    };
    return attachDragEventListeners(ctx);
  }, [canAcceptDrop, onAddFiles]);

  return dragActive;
}
