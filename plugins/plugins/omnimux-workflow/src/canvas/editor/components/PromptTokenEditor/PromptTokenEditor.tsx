/**
 * PromptTokenEditor — 富文本 Token 编辑器 (Issue #714 / Issue #737 / Issue #705).
 *
 * 核心特性：
 * 1. 受控 ContentEditable + React Atomic Span 胶囊容器；
 * 2. Token 胶囊：<span class="wf-prompt-token nodrag" contenteditable="false">，内含按类型区分的缩略图/图标与编号标签（通过 Backspace/Delete 整块删除）；
 * 3. 按键与输入边界：Backspace/Delete 原子删除 Token，键入 @ 呼出 MentionPopover（避开邮箱误触），支持多行换行与纯文本粘贴；
 * 4. 对外暴露 ref: { insertToken, focus, getMarkdown }，支持卡槽卡片点击一键注入；
 * 5. 100% 消费 DSH --dsw-* tokens，亮/暗双主题对比达标；右下角渲染字数统计元数据栏。
 */

import React, {
  forwardRef,
  useCallback,
  useEffect,
  useImperativeHandle,
  useMemo,
  useRef,
  useState,
} from 'react';
import type { MaterialType } from '../../../../shared/canvasTypes.ts';
import type {
  NodeSlotEngineState,
  PromptReferenceToken,
} from '../../../../shared/graph/slotContractTypes.ts';
import {
  formatPromptTokenDisplayLabel,
  formatPromptTokenTitle,
  measurePromptDisplayLength,
  parseSlottedMediaRefs,
  type PromptRefLocale,
  type PromptRefResolveEntry,
} from '../../../../shared/graph/promptRefFormat.ts';
import {
  parseMarkdownToTokenSegments,
  type PromptTokenKind,
} from './promptTokenCompiler.ts';
import MentionPopover from './MentionPopover.tsx';
import { sanitizePromptRefLabel, type ReferenceCandidate } from './referenceCandidates.ts';
import { useT } from '../../../i18n';

export interface PromptTokenEditorRef {
  insertToken: (token: PromptReferenceToken) => void;
  focus: () => void;
  getMarkdown: () => string;
  selectTextRange: (start: number, end: number) => void;
}

export interface PromptTokenEditorProps {
  value?: string;
  placeholder?: string;
  rows?: number;
  isExpanded?: boolean;
  disabled?: boolean;
  className?: string;
  slotState?: NodeSlotEngineState;
  currentReferences?: ReferenceCandidate[];
  canvasReferences?: ReferenceCandidate[];
  onCommitReference?: (token: PromptReferenceToken, prompt: string) => boolean;
  onOpenResourcePicker?: () => void;
  onHistoryStep?: (redo: boolean) => void;
  children?: React.ReactNode;
  maxLength?: number;
  /** 外部权威计数（如音频朗读正文 code point 闸门）；缺省时回退到可视长度。 */
  countOverride?: number;
  materialType?: string;
  onChange?: (value: string) => void;
  onKeyDown?: (e: React.KeyboardEvent<HTMLDivElement>) => void;
}

const EMPTY_REFS: ReferenceCandidate[] = [];
const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'BLOCKQUOTE']);
const AT_TRIGGER_RE = /(?:^|(?<![A-Za-z0-9._%+-]))[@＠]((?:图片|图|视频|音频|image|img|video|vid|audio)\s\d*|[^@＠\s\[\]]*)$/i;
const SVG_NS = 'http://www.w3.org/2000/svg';

function isSentinelBrBlock(el: HTMLElement): boolean {
  return (
    el.childNodes.length === 1 &&
    el.firstChild?.nodeType === Node.ELEMENT_NODE &&
    (el.firstChild as HTMLElement).tagName === 'BR'
  );
}

/**
 * 将容器 DOM 节点树序列化为存储 Markdown 字符串（支持 Chromium Enter 产生的 div/p 多行块）。
 */
function domToMarkdown(container: HTMLElement): string {
  let result = '';
  const nodes = container.childNodes;

  for (let i = 0; i < nodes.length; i++) {
    const node = nodes[i];
    if (!node) continue;
    if (node.nodeType === Node.TEXT_NODE) {
      result += node.nodeValue ?? '';
    } else if (node.nodeType === Node.ELEMENT_NODE) {
      const el = node as HTMLElement;
      if (el.classList.contains('wf-prompt-token')) {
        const raw = el.getAttribute('data-raw');
        if (raw) {
          result += raw;
        } else {
          const nid = el.getAttribute('data-node-id') ?? '';
          const sidx = el.getAttribute('data-slot-index') ?? '0';
          const lbl = sanitizePromptRefLabel(el.getAttribute('data-label') ?? '');
          result += `@ref[${nid}:${sidx}:${lbl}]`;
        }
      } else if (el.tagName === 'BR') {
        result += '\n';
      } else if (BLOCK_TAGS.has(el.tagName)) {
        if (i > 0) result += '\n';
        if (!isSentinelBrBlock(el)) {
          result += domToMarkdown(el);
        }
      } else {
        result += domToMarkdown(el);
      }
    }
  }

  return result;
}

interface DomBoundaryPoint {
  node: Node;
  offset: number;
}

/** Resolve a DOM Range endpoint inside ContentEditable corresponding to a serialized markdown offset. */
function resolveDomPositionForMarkdownOffset(container: HTMLElement, targetOffset: number): DomBoundaryPoint {
  const clamped = Math.max(0, targetOffset);
  let cursor = 0;

  const walk = (parent: HTMLElement): DomBoundaryPoint | null => {
    const nodes = parent.childNodes;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (!node) continue;
      if (node.nodeType === Node.TEXT_NODE) {
        const len = node.nodeValue?.length ?? 0;
        if (clamped <= cursor + len) {
          return { node, offset: clamped - cursor };
        }
        cursor += len;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as HTMLElement;
        if (el.classList.contains('wf-prompt-token')) {
          const raw = el.getAttribute('data-raw')
            || `@ref[${el.getAttribute('data-node-id') ?? ''}:${el.getAttribute('data-slot-index') ?? '0'}:${sanitizePromptRefLabel(el.getAttribute('data-label') ?? '')}]`;
          if (clamped <= cursor) return { node: parent, offset: i };
          cursor += raw.length;
          if (clamped <= cursor) return { node: parent, offset: i + 1 };
        } else if (el.tagName === 'BR') {
          if (clamped <= cursor) return { node: parent, offset: i };
          cursor += 1;
          if (clamped <= cursor) return { node: parent, offset: i + 1 };
        } else if (BLOCK_TAGS.has(el.tagName)) {
          if (i > 0) {
            if (clamped <= cursor) return { node: parent, offset: i };
            cursor += 1;
          }
          if (!isSentinelBrBlock(el)) {
            const inner = walk(el);
            if (inner) return inner;
          }
        } else {
          const inner = walk(el);
          if (inner) return inner;
        }
      }
    }
    return null;
  };

  return walk(container) ?? { node: container, offset: container.childNodes.length };
}

/** Inverse of resolveDomPositionForMarkdownOffset: compute serialized markdown offset for a DOM boundary point. */
function getMarkdownOffsetForDomPoint(container: HTMLElement, targetNode: Node, targetOffset: number): number {
  let cursor = 0;

  const walk = (parent: HTMLElement): number | null => {
    const nodes = parent.childNodes;
    if (parent === targetNode && targetOffset === 0) return cursor;
    for (let i = 0; i < nodes.length; i += 1) {
      if (parent === targetNode && i === targetOffset) return cursor;
      const node = nodes[i];
      if (!node) continue;
      if (node.nodeType === Node.TEXT_NODE) {
        const len = node.nodeValue?.length ?? 0;
        if (node === targetNode) {
          return cursor + Math.max(0, Math.min(targetOffset, len));
        }
        cursor += len;
      } else if (node.nodeType === Node.ELEMENT_NODE) {
        const el = node as HTMLElement;
        if (el.classList.contains('wf-prompt-token')) {
          const raw = el.getAttribute('data-raw')
            || `@ref[${el.getAttribute('data-node-id') ?? ''}:${el.getAttribute('data-slot-index') ?? '0'}:${sanitizePromptRefLabel(el.getAttribute('data-label') ?? '')}]`;
          if (el.contains(targetNode)) return cursor + raw.length;
          cursor += raw.length;
        } else if (el.tagName === 'BR') {
          cursor += 1;
        } else if (BLOCK_TAGS.has(el.tagName)) {
          if (i > 0) cursor += 1;
          if (!isSentinelBrBlock(el)) {
            const found = walk(el);
            if (found !== null) return found;
          } else if (el.contains(targetNode)) {
            return cursor;
          }
        } else {
          const found = walk(el);
          if (found !== null) return found;
        }
      }
    }
    if (parent === targetNode && targetOffset >= nodes.length) return cursor;
    return null;
  };

  return walk(container) ?? cursor;
}

function captureMarkdownSelection(editor: HTMLElement): { start: number; end: number } | null {
  if (typeof window === 'undefined' || !window.getSelection) return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return null;
  const a = getMarkdownOffsetForDomPoint(editor, range.startContainer, range.startOffset);
  const b = getMarkdownOffsetForDomPoint(editor, range.endContainer, range.endOffset);
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

function restoreMarkdownSelection(editor: HTMLElement, offsets: { start: number; end: number } | null): Range | null {
  if (!offsets || typeof window === 'undefined' || !window.getSelection) return null;
  const sel = window.getSelection();
  if (!sel) return null;
  const startPoint = resolveDomPositionForMarkdownOffset(editor, offsets.start);
  const endPoint = resolveDomPositionForMarkdownOffset(editor, offsets.end);
  const range = document.createRange();
  range.setStart(startPoint.node, startPoint.offset);
  range.setEnd(endPoint.node, endPoint.offset);
  sel.removeAllRanges();
  sel.addRange(range);
  return range;
}

function computeTokenStructureSignature(
  segments: ReturnType<typeof parseMarkdownToTokenSegments>,
): string {
  return segments
    .filter((seg): seg is Extract<(typeof segments)[number], { type: 'token' }> => seg.type === 'token')
    .map((seg) => `${seg.tokenKind ?? 'node-ref'}:${seg.raw}:${seg.token.nodeId}`)
    .join('|');
}

function readDomTokenStructureSignature(editor: HTMLElement): string {
  return [...editor.querySelectorAll<HTMLElement>('.wf-prompt-token')]
    .map((el) => `${el.getAttribute('data-token-kind') ?? 'node-ref'}:${el.getAttribute('data-raw') ?? ''}:${el.getAttribute('data-node-id') ?? ''}`)
    .join('|');
}

/** 根据素材类型创建对应的 24x24 矢量图标 SVG。 */
function createMaterialIconSvg(materialType: MaterialType | string): SVGSVGElement {
  const icon = document.createElementNS(SVG_NS, 'svg');
  icon.setAttribute('class', 'wf-prompt-token__icon');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '1.75');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');
  icon.setAttribute('aria-hidden', 'true');

  const paths: string[] = [];
  if (materialType === 'text') {
    paths.push('M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M8 13h8', 'M8 17h5');
  } else if (materialType === 'audio') {
    paths.push('M9 18V5l12-2v13');
    const c1 = document.createElementNS(SVG_NS, 'circle');
    c1.setAttribute('cx', '6'); c1.setAttribute('cy', '18'); c1.setAttribute('r', '3');
    const c2 = document.createElementNS(SVG_NS, 'circle');
    c2.setAttribute('cx', '18'); c2.setAttribute('cy', '16'); c2.setAttribute('r', '3');
    icon.appendChild(c1);
    icon.appendChild(c2);
  } else if (materialType === 'video') {
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '2'); rect.setAttribute('y', '5'); rect.setAttribute('width', '14'); rect.setAttribute('height', '14'); rect.setAttribute('rx', '2');
    icon.appendChild(rect);
    paths.push('m16 10 6-3v10l-6-3z');
  } else if (materialType === 'document') {
    paths.push('M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z', 'M14 2v6h6', 'M10 12.5a1 1 0 0 0-1 1v1a1 1 0 0 1-1 1 1 1 0 0 1 1 1v1a1 1 0 0 0 1 1', 'M14 12.5a1 1 0 0 1 1 1v1a1 1 0 0 0 1 1 1 1 0 0 0-1 1v1a1 1 0 0 1-1 1');
  } else {
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '3'); rect.setAttribute('y', '3'); rect.setAttribute('width', '18'); rect.setAttribute('height', '18'); rect.setAttribute('rx', '2');
    const c = document.createElementNS(SVG_NS, 'circle');
    c.setAttribute('cx', '9'); c.setAttribute('cy', '9'); c.setAttribute('r', '2');
    icon.appendChild(rect);
    icon.appendChild(c);
    paths.push('m21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21');
  }

  for (const d of paths) {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', d);
    icon.appendChild(path);
  }
  return icon;
}

/** 创建引用胶囊内的图片/视频缩略图或模态矢量图标。 */
function createTokenMediaNode(token: PromptReferenceToken, displayLabel: string): HTMLElement | SVGSVGElement {
  if (token.mediaUrl && token.materialType === 'image') {
    const img = document.createElement('img');
    img.src = token.mediaUrl;
    img.alt = displayLabel;
    img.className = 'wf-prompt-token__thumb';
    img.addEventListener('error', () => {
      img.replaceWith(createMaterialIconSvg('image'));
    }, { once: true });
    return img;
  }
  if (token.mediaUrl && token.materialType === 'video') {
    const video = document.createElement('video');
    video.src = token.mediaUrl;
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.setAttribute('aria-hidden', 'true');
    video.className = 'wf-prompt-token__thumb';
    video.addEventListener('error', () => {
      video.replaceWith(createMaterialIconSvg('video'));
    }, { once: true });
    return video;
  }
  return createMaterialIconSvg(token.materialType);
}

/** 创建原子化 Token Span 元素 */
function createTokenSpan(
  token: PromptReferenceToken,
  raw: string,
  locale: PromptRefLocale = 'zh',
  tokenKind: PromptTokenKind = 'node-ref',
): HTMLElement {
  const displayLabel = formatPromptTokenDisplayLabel(token, locale);
  const titleText = formatPromptTokenTitle(token, locale);
  const span = document.createElement('span');
  span.className = 'wf-prompt-token nodrag';
  span.setAttribute('contenteditable', 'false');
  span.setAttribute('data-token-kind', tokenKind);
  span.setAttribute('data-raw', raw);
  span.setAttribute('data-node-id', token.nodeId);
  span.setAttribute('data-slot-index', String(token.slotIndex));
  span.setAttribute('data-label', token.label);
  span.setAttribute('data-display-label', displayLabel);
  span.setAttribute('data-material-type', token.materialType);
  span.title = titleText;

  // 图片/视频缩略图或按模态区分的矢量图标（裂图时自动降级对应图标）
  span.appendChild(createTokenMediaNode(token, displayLabel));

  // Label（媒体类型显示“图片 1 / 视频 1 / 音频 1”，文本/文档保持节点名）
  const labelSpan = document.createElement('span');
  labelSpan.className = 'wf-prompt-token__label';
  labelSpan.textContent = displayLabel;
  span.appendChild(labelSpan);

  return span;
}

/** 跳过零长度空文本节点，查找紧邻光标前/后的兄弟节点。 */
function findAdjacentSibling(node: Node | null, direction: 'prev' | 'next'): Node | null {
  let cursor = direction === 'prev' ? node?.previousSibling ?? null : node?.nextSibling ?? null;
  while (cursor && cursor.nodeType === Node.TEXT_NODE && !(cursor.nodeValue?.length)) {
    cursor = direction === 'prev' ? cursor.previousSibling : cursor.nextSibling;
  }
  return cursor;
}

/** 定位光标前的 `@query` 文本范围（兼容文本节点及元素后紧邻文本节点）。 */
function resolveAtQueryAtSelection(
  editor: HTMLElement,
  selection: Selection | null,
): { replacement: Range; query: string } | null {
  if (!selection || selection.rangeCount === 0) return null;
  const range = selection.getRangeAt(0);
  if (!range.collapsed) return null;

  let textNode: Text | null = null;
  let offset = 0;

  if (range.startContainer.nodeType === Node.TEXT_NODE && editor.contains(range.startContainer)) {
    textNode = range.startContainer as Text;
    offset = range.startOffset;
  } else if (range.startContainer.nodeType === Node.ELEMENT_NODE && editor.contains(range.startContainer) && range.startOffset > 0) {
    const prev = range.startContainer.childNodes[range.startOffset - 1];
    if (prev && prev.nodeType === Node.TEXT_NODE) {
      textNode = prev as Text;
      offset = prev.nodeValue?.length ?? 0;
    }
  }

  if (!textNode) return null;
  const textContent = textNode.nodeValue ?? '';
  const match = AT_TRIGGER_RE.exec(textContent.slice(0, offset));
  if (!match) return null;

  const replacement = document.createRange();
  replacement.setStart(textNode, offset - match[0].length);
  replacement.setEnd(textNode, offset);
  return { replacement, query: match[1] ?? '' };
}

/** 测量 `@query` 范围的视口矩形，不可用时回退光标/编辑器矩形。 */
function measureMentionAnchorRect(range: Range, editor: HTMLElement): { x: number; y: number; bottom: number } {
  const rect = range.getBoundingClientRect();
  if (rect.width > 0 || rect.height > 0) {
    const lineHeight = rect.height > 0 ? rect.height : 22;
    return { x: rect.left, y: rect.top, bottom: rect.bottom > rect.top ? rect.bottom : rect.top + lineHeight };
  }
  const fallback = editor.getBoundingClientRect();
  return { x: fallback.left, y: fallback.top, bottom: fallback.top + 22 };
}

export const PromptTokenEditor = forwardRef<PromptTokenEditorRef, PromptTokenEditorProps>(
  (
    {
      value = '',
      placeholder,
      rows: _rows,
      isExpanded = false,
      disabled = false,
      className = '',
      slotState,
      currentReferences = EMPTY_REFS,
      canvasReferences = EMPTY_REFS,
      onCommitReference,
      onOpenResourcePicker,
      onHistoryStep,
      children,
      maxLength,
      countOverride,
      materialType,
      onChange,
      onKeyDown: externalOnKeyDown,
    },
    ref,
  ) => {
    const t = useT();
    const locale: PromptRefLocale = t('node.type.image') === 'Image' ? 'en' : 'zh';
    const composingRef = useRef(false);
    const mentionRangeRef = useRef<Range | null>(null);
    const caretRangeRef = useRef<Range | null>(null);
    const [mentionQuery, setMentionQuery] = useState('');
    const containerRef = useRef<HTMLDivElement | null>(null);
    const editorRef = useRef<HTMLDivElement | null>(null);
    const lastRenderedMarkdownRef = useRef<string>('');
    const lastPropValueRef = useRef<string | undefined>(undefined);
    const disabledRef = useRef(disabled);
    disabledRef.current = disabled;

    const metaRef = useRef({ slotState, currentReferences, canvasReferences });
    metaRef.current = { slotState, currentReferences, canvasReferences };

    const [mentionOpen, setMentionOpen] = useState(false);
    const [mentionPosition, setMentionPosition] = useState<{ x: number; y: number; bottom?: number } | null>(null);

    // 最大字数：生图 7500，视频及其他默认 7000，或由外部传入
    const effectiveMaxLength = maxLength ?? (materialType === 'image' ? 7500 : 7000);

    const resolveEntries = useMemo<PromptRefResolveEntry[]>(() => {
      const seen = new Set<string>();
      const entries: PromptRefResolveEntry[] = [];
      const push = (nodeId: string, refMaterialType?: MaterialType, slotIndex?: number) => {
        if (!nodeId || seen.has(nodeId)) return;
        seen.add(nodeId);
        entries.push({ nodeId, materialType: refMaterialType, slotIndex });
      };
      for (const item of currentReferences) push(item.nodeId, item.materialType, item.slotIndex);
      if (slotState) {
        for (const item of slotState.activeSlots) push(item.sourceNodeId, item.materialType, item.slotIndex);
        for (const item of slotState.overflowPool) push(item.sourceNodeId, item.materialType, undefined);
      }
      for (const item of canvasReferences) push(item.nodeId, item.materialType, item.slotIndex);
      return entries;
    }, [currentReferences, canvasReferences, slotState]);

    // 按当前展示格式（图片 N / 视频 N / 音频 N）计算可视字符数，确保与模型侧口径一致
    const visualLength = useMemo(
      () => measurePromptDisplayLength(value, {
        references: resolveEntries,
        slottedReferences: currentReferences,
        locale,
      }),
      [value, resolveEntries, currentReferences, locale],
    );

    // 展示计数与超限态：外部闸门计数优先，保证与生成阻断口径一致
    const displayCount = countOverride ?? visualLength;
    const exceeded = displayCount > effectiveMaxLength;

    // 删除 Token 回调（清理多余空格并把光标放回删除处）
    const handleTokenDelete = useCallback(
      (span: HTMLElement) => {
        if (!editorRef.current || disabledRef.current) return;
        const parent = span.parentNode;
        if (!parent) return;

        const prev = findAdjacentSibling(span, 'prev');
        const next = findAdjacentSibling(span, 'next');
        // 清理插入 Token 时附带的紧邻空格避免双空格残留
        if (next && next.nodeType === Node.TEXT_NODE && (next.nodeValue ?? '').startsWith(' ')) {
          const prevEndsSpace = prev?.nodeType === Node.TEXT_NODE && /\s$/.test(prev.nodeValue ?? '');
          if (!prev || prevEndsSpace) {
            next.nodeValue = (next.nodeValue ?? '').slice(1);
          }
        }

        const caretRange = document.createRange();
        const spanIndex = Array.prototype.indexOf.call(parent.childNodes, span);
        span.remove();

        if (prev && prev.nodeType === Node.TEXT_NODE && parent.contains(prev)) {
          caretRange.setStart(prev, prev.nodeValue?.length ?? 0);
        } else if (next && next.nodeType === Node.TEXT_NODE && parent.contains(next)) {
          caretRange.setStart(next, 0);
        } else {
          caretRange.setStart(parent, Math.max(0, Math.min(spanIndex, parent.childNodes.length)));
        }
        caretRange.collapse(true);
        const sel = typeof window !== 'undefined' ? window.getSelection() : null;
        if (sel) {
          sel.removeAllRanges();
          sel.addRange(caretRange);
        }
        caretRangeRef.current = caretRange.cloneRange();

        const md = domToMarkdown(editorRef.current);
        lastRenderedMarkdownRef.current = md;
        onChange?.(md);
      },
      [onChange],
    );

    // 同步 Markdown 串到 ContentEditable DOM（引用稳定，避免重渲染重置光标）
    const syncMarkdownToDom = useCallback(
      (md: string) => {
        const editor = editorRef.current;
        if (!editor) return;
        editor.innerHTML = '';

        const { slotState: state, currentReferences: currRefs, canvasReferences: canvasRefs } = metaRef.current;
        const segments = parseMarkdownToTokenSegments(md, state, [...currRefs, ...canvasRefs], {
          slottedReferences: currRefs,
          matchSlottedRefs: true,
        });
        for (const seg of segments) {
          if (seg.type === 'text') {
            const lines = seg.text.split('\n');
            lines.forEach((line, idx) => {
              if (idx > 0) {
                editor.appendChild(document.createElement('br'));
              }
              if (line) {
                editor.appendChild(document.createTextNode(line));
              }
            });
          } else {
            const tokenSpan = createTokenSpan(seg.token, seg.raw, locale, seg.tokenKind ?? 'node-ref');
            editor.appendChild(tokenSpan);
          }
        }
        lastRenderedMarkdownRef.current = md;
      },
      [locale],
    );

    // Refresh atomic token label, slot ordinal and media; promote/demote slotted tokens when structure changes.
    const syncTokenMedia = useCallback((options?: { allowWhenFocused?: boolean }) => {
      const editor = editorRef.current;
      if (!editor || composingRef.current) return;
      const { slotState: state, currentReferences: currRefs, canvasReferences: canvasRefs } = metaRef.current;
      const refs = [...currRefs, ...canvasRefs];
      const currentMd = domToMarkdown(editor);
      const expectedSegments = parseMarkdownToTokenSegments(currentMd, state, refs, {
        slottedReferences: currRefs,
        matchSlottedRefs: true,
      });
      const expectedSig = computeTokenStructureSignature(expectedSegments);
      const domSig = readDomTokenStructureSignature(editor);

      if (expectedSig !== domSig) {
        const isFocused = typeof document !== 'undefined' && document.activeElement === editor;
        const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
        const inActiveAtQuery = isFocused && (mentionOpen || Boolean(resolveAtQueryAtSelection(editor, sel)));
        if (!isFocused || (options?.allowWhenFocused && !inActiveAtQuery)) {
          const savedOffsets = isFocused ? captureMarkdownSelection(editor) : null;
          syncMarkdownToDom(currentMd);
          if (isFocused && savedOffsets) {
            const restored = restoreMarkdownSelection(editor, savedOffsets);
            if (restored) caretRangeRef.current = restored.cloneRange();
          }
          return;
        }
      }

      const tokenSpans = [...editor.querySelectorAll<HTMLElement>('.wf-prompt-token')];
      const tokenSegs = expectedSegments.filter(
        (seg): seg is Extract<(typeof expectedSegments)[number], { type: 'token' }> => seg.type === 'token',
      );
      for (let i = 0; i < tokenSpans.length; i += 1) {
        const span = tokenSpans[i]!;
        const matchedSeg = tokenSegs[i];
        const raw = span.getAttribute('data-raw') ?? '';
        const segment = matchedSeg && matchedSeg.raw === raw
          ? matchedSeg
          : parseMarkdownToTokenSegments(raw, state, refs, {
              slottedReferences: currRefs,
              matchSlottedRefs: true,
            })[0];
        if (segment?.type !== 'token') continue;
        const token = segment.token;
        const displayLabel = formatPromptTokenDisplayLabel(token, locale);
        const titleText = formatPromptTokenTitle(token, locale);
        const labelEl = span.querySelector<HTMLElement>('.wf-prompt-token__label');
        if (labelEl && labelEl.textContent !== displayLabel) {
          labelEl.textContent = displayLabel;
        }
        if (span.title !== titleText) span.title = titleText;
        span.setAttribute('data-token-kind', segment.tokenKind ?? 'node-ref');
        span.setAttribute('data-slot-index', String(token.slotIndex));
        span.setAttribute('data-display-label', displayLabel);
        const prevMaterialType = span.getAttribute('data-material-type');
        const media = span.querySelector('.wf-prompt-token__thumb, .wf-prompt-token__icon');
        if (
          ((media?.tagName === 'IMG' && token.materialType === 'image') || (media?.tagName === 'VIDEO' && token.materialType === 'video'))
          && token.mediaUrl
        ) {
          if (media.getAttribute('src') !== token.mediaUrl) media.setAttribute('src', token.mediaUrl);
          if (media.tagName === 'IMG' && media.getAttribute('alt') !== displayLabel) media.setAttribute('alt', displayLabel);
        } else if (
          media
          && ((token.mediaUrl && (token.materialType === 'image' || token.materialType === 'video'))
            || media.tagName === 'IMG'
            || media.tagName === 'VIDEO'
            || prevMaterialType !== token.materialType)
        ) {
          media.replaceWith(createTokenMediaNode(token, displayLabel));
        }
        span.setAttribute('data-material-type', token.materialType);
      }
    }, [locale, mentionOpen, syncMarkdownToDom]);

    useEffect(() => {
      syncTokenMedia({ allowWhenFocused: true });
    }, [syncTokenMedia, slotState, currentReferences, canvasReferences, locale]);

    // 仅当外部受控 value 实质发生变化且与当前编辑器内容不一致时才重建 DOM，绝不在本地输入期间重置光标
    useEffect(() => {
      if (typeof window === 'undefined' || !editorRef.current) return;
      if (value === lastPropValueRef.current) return;
      lastPropValueRef.current = value;
      const currentDomMd = domToMarkdown(editorRef.current);
      if (value !== currentDomMd) {
        syncMarkdownToDom(value);
      } else {
        lastRenderedMarkdownRef.current = value;
      }
    }, [value, syncMarkdownToDom]);

    useEffect(() => {
      if (disabled && mentionOpen) {
        mentionRangeRef.current = null;
        setMentionOpen(false);
      }
    }, [disabled, mentionOpen]);

    // 编辑器内部滚动时同步浮层定位或及时收起
    useEffect(() => {
      const editor = editorRef.current;
      if (!mentionOpen || !editor) return;
      const onScroll = () => {
        const range = mentionRangeRef.current;
        if (!range || !editor.contains(range.startContainer)) {
          setMentionOpen(false);
          return;
        }
        const anchor = measureMentionAnchorRect(range, editor);
        const box = editor.getBoundingClientRect();
        if (anchor.bottom < box.top || anchor.y > box.bottom) {
          setMentionOpen(false);
          return;
        }
        setMentionPosition(anchor);
      };
      editor.addEventListener('scroll', onScroll, { passive: true });
      return () => editor.removeEventListener('scroll', onScroll);
    }, [mentionOpen]);

    // 输入事件处理：更新 Markdown、检查 `@` 触发并通知父级
    const handleInput = useCallback(() => {
      const editor = editorRef.current;
      if (!editor) return;
      const md = domToMarkdown(editor);
      lastRenderedMarkdownRef.current = md;
      onChange?.(md);

      if (disabled || composingRef.current) {
        setMentionOpen(false);
        return;
      }
      mentionRangeRef.current = null;
      if (typeof window !== 'undefined' && window.getSelection) {
        const sel = window.getSelection();
        if (sel && sel.rangeCount > 0) {
          const currentRange = sel.getRangeAt(0);
          if (editor.contains(currentRange.startContainer)) {
            caretRangeRef.current = currentRange.cloneRange();
          }
          const resolved = resolveAtQueryAtSelection(editor, sel);
          if (resolved) {
            mentionRangeRef.current = resolved.replacement;
            setMentionPosition(measureMentionAnchorRect(resolved.replacement, editor));
            setMentionQuery(resolved.query);
            setMentionOpen(true);
            return;
          }
          setMentionOpen(false);
          // Promote closed slotted refs (e.g. after typing space/punctuation/newline past @Image1) without disrupting typing.
          const { slotState: state, currentReferences: currRefs, canvasReferences: canvasRefs } = metaRef.current;
          if (currRefs.length > 0 && parseSlottedMediaRefs(md).length > 0) {
            const expectedSegments = parseMarkdownToTokenSegments(md, state, [...currRefs, ...canvasRefs], {
              slottedReferences: currRefs,
              matchSlottedRefs: true,
            });
            if (computeTokenStructureSignature(expectedSegments) !== readDomTokenStructureSignature(editor)) {
              const savedOffsets = captureMarkdownSelection(editor);
              syncMarkdownToDom(md);
              if (savedOffsets) {
                const restored = restoreMarkdownSelection(editor, savedOffsets);
                if (restored) caretRangeRef.current = restored.cloneRange();
              }
            }
          }
          return;
        }
      }
      setMentionOpen(false);
    }, [disabled, onChange, syncMarkdownToDom]);

    // 粘贴纯文本清洗与常见 `@` 素材引用即时适配（匹配即显示缩略图胶囊，不匹配保留原文）
    const handlePaste = useCallback(
      (e: React.ClipboardEvent<HTMLDivElement>) => {
        if (disabled) {
          e.preventDefault();
          return;
        }
        const plain = e.clipboardData?.getData('text/plain');
        if (typeof plain !== 'string') return;
        e.preventDefault();
        const editor = editorRef.current;
        if (!editor) return;
        const sel = window.getSelection();
        const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
        if (!sel || !range || !editor.contains(range.startContainer) || !editor.contains(range.endContainer)) {
          return;
        }
        range.deleteContents();
        const normalizedPlain = plain.replace(/\r\n?/g, '\n');
        const { slotState: state, currentReferences: currRefs, canvasReferences: canvasRefs } = metaRef.current;
        const segments = parseMarkdownToTokenSegments(normalizedPlain, state, [...currRefs, ...canvasRefs], {
          slottedReferences: currRefs,
          matchSlottedRefs: true,
        });
        const frag = document.createDocumentFragment();
        let lastInserted: Node | null = null;
        for (const seg of segments) {
          if (seg.type === 'text') {
            const lines = seg.text.split('\n');
            for (let idx = 0; idx < lines.length; idx++) {
              const line = lines[idx] ?? '';
              if (idx > 0) {
                const br = document.createElement('br');
                frag.appendChild(br);
                lastInserted = br;
              }
              if (line.length > 0) {
                const tn = document.createTextNode(line);
                frag.appendChild(tn);
                lastInserted = tn;
              }
            }
          } else {
            const tokenSpan = createTokenSpan(seg.token, seg.raw, locale, seg.tokenKind ?? 'node-ref');
            frag.appendChild(tokenSpan);
            lastInserted = tokenSpan;
          }
        }
        range.insertNode(frag);
        if (lastInserted) {
          const nextRange = document.createRange();
          if (lastInserted.nodeType === Node.TEXT_NODE) {
            nextRange.setStart(lastInserted, lastInserted.nodeValue?.length ?? 0);
          } else {
            nextRange.setStartAfter(lastInserted);
          }
          nextRange.collapse(true);
          sel.removeAllRanges();
          sel.addRange(nextRange);
          caretRangeRef.current = nextRange.cloneRange();
        }
        handleInput();
      },
      [disabled, handleInput, locale],
    );

    // 插入 Token 纯实现
    const insertTokenImpl = useCallback(
      (token: PromptReferenceToken) => {
        const editor = editorRef.current;
        if (!editor || disabled || composingRef.current) return;
        const before = domToMarkdown(editor);
        const safeLabel = sanitizePromptRefLabel(token.label);
        const liveRef = metaRef.current.currentReferences.find((item) => item.nodeId === token.nodeId);
        const normalizedSlotIndex = token.materialType === 'text'
          ? -1
          : (liveRef && liveRef.slotIndex >= 0 ? liveRef.slotIndex : token.slotIndex);
        const expectedRaw = `@ref[${token.nodeId}:${normalizedSlotIndex}:${safeLabel}]`;
        const normalizedToken: PromptReferenceToken = {
          ...token,
          label: safeLabel,
          slotIndex: normalizedSlotIndex,
          raw: token.raw && token.label === safeLabel && token.slotIndex === normalizedSlotIndex
            ? token.raw
            : expectedRaw,
        };
        const tokenSpan = createTokenSpan(normalizedToken, normalizedToken.raw, locale);

        if (typeof window !== 'undefined' && window.getSelection) {
          const sel = window.getSelection();
          const withinEditor = (range: Range | null): range is Range => Boolean(range
            && editor.contains(range.startContainer)
            && editor.contains(range.endContainer));
          const mention = mentionOpen ? mentionRangeRef.current : null;
          const active = sel?.rangeCount ? sel.getRangeAt(0) : null;
          const saved = caretRangeRef.current;
          // Query replacement owns its range; slot insertion follows the live selection,
          // falling back to the blur snapshot only when selection leaves the editor.
          const target = withinEditor(mention) ? mention : withinEditor(active) ? active : withinEditor(saved) ? saved : null;
          const range = target?.cloneRange() ?? null;
          if (sel && range) {
            range.deleteContents();
            range.insertNode(tokenSpan);

            // 将光标移至 Token 之后并追加一个空格方便后续键入
            const spaceNode = document.createTextNode(' ');
            if (tokenSpan.nextSibling) {
              tokenSpan.parentNode?.insertBefore(spaceNode, tokenSpan.nextSibling);
            } else {
              tokenSpan.parentNode?.appendChild(spaceNode);
            }
            range.setStartAfter(spaceNode);
            range.collapse(true);
            sel.removeAllRanges();
            sel.addRange(range);
            caretRangeRef.current = range.cloneRange();
          } else {
            editor.appendChild(tokenSpan);
            const spaceNode = document.createTextNode(' ');
            editor.appendChild(spaceNode);
            if (sel) {
              const tailRange = document.createRange();
              tailRange.setStartAfter(spaceNode);
              tailRange.collapse(true);
              sel.removeAllRanges();
              sel.addRange(tailRange);
              caretRangeRef.current = tailRange.cloneRange();
            }
          }
        } else {
          editor.appendChild(tokenSpan);
        }

        const nextMd = domToMarkdown(editor);
        if (onCommitReference && !onCommitReference(normalizedToken, nextMd)) {
          syncMarkdownToDom(before);
          mentionRangeRef.current = null;
          setMentionOpen(false);
          return;
        }
        lastRenderedMarkdownRef.current = nextMd;
        if (!onCommitReference) onChange?.(nextMd);
        mentionRangeRef.current = null;
        setMentionOpen(false);
        editor.focus();
      },
      [onChange, onCommitReference, syncMarkdownToDom, mentionOpen, disabled, locale],
    );

    // 键盘事件处理（拦截 Backspace/Delete 防止字符破碎，路由 Undo/Redo 与弹层键位）
    const handleKeyDown = useCallback(
      (e: React.KeyboardEvent<HTMLDivElement>) => {
        if (disabledRef.current) {
          e.preventDefault();
          return;
        }
        if (composingRef.current || e.nativeEvent.isComposing || e.keyCode === 229) return;
        if (onHistoryStep && (e.metaKey || e.ctrlKey) && ['z', 'y'].includes(e.key.toLowerCase())) {
          e.preventDefault(); e.stopPropagation(); setMentionOpen(false);
          onHistoryStep(e.shiftKey || e.key.toLowerCase() === 'y');
          return;
        }
        if (mentionOpen && ['Enter', 'Tab', 'ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Escape'].includes(e.key)) return;
        externalOnKeyDown?.(e);
        if (e.defaultPrevented) return;

        if ((e.key === 'Backspace' || e.key === 'Delete') && editorRef.current) {
          const selection = window.getSelection();
          const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
          if (range?.collapsed) {
            const container = range.startContainer;
            const offset = range.startOffset;
            let candidate: Node | null = null;
            if (container.nodeType === Node.TEXT_NODE) {
              if (e.key === 'Backspace' && offset === 0) {
                candidate = findAdjacentSibling(container, 'prev');
              } else if (e.key === 'Delete' && offset === (container.nodeValue?.length ?? 0)) {
                candidate = findAdjacentSibling(container, 'next');
              }
            } else {
              const targetIdx = e.key === 'Backspace' ? offset - 1 : offset;
              const rawChild = container.childNodes[targetIdx] ?? null;
              if (rawChild && rawChild.nodeType === Node.TEXT_NODE && !(rawChild.nodeValue?.length)) {
                candidate = findAdjacentSibling(rawChild, e.key === 'Backspace' ? 'prev' : 'next');
              } else {
                candidate = rawChild;
              }
            }
            if (candidate instanceof HTMLElement && candidate.classList.contains('wf-prompt-token')) {
              e.preventDefault();
              handleTokenDelete(candidate);
              return;
            }
          }
        }
      },
      [externalOnKeyDown, handleTokenDelete, mentionOpen, onHistoryStep],
    );

    const handleSelectionSnapshot = useCallback(() => {
      const editor = editorRef.current;
      if (!editor) return;
      const selection = typeof window !== 'undefined' ? window.getSelection() : null;
      if (selection?.rangeCount && editor.contains(selection.anchorNode)) {
        caretRangeRef.current = selection.getRangeAt(0).cloneRange();
      }
      if (mentionOpen && selection && !resolveAtQueryAtSelection(editor, selection)) {
        mentionRangeRef.current = null;
        setMentionOpen(false);
      }
    }, [mentionOpen]);

    // 对外暴露 ref 操作
    useImperativeHandle(
      ref,
      () => ({
        insertToken: (token: PromptReferenceToken) => {
          insertTokenImpl(token);
        },
        focus: () => {
          editorRef.current?.focus();
        },
        getMarkdown: () => {
          return editorRef.current ? domToMarkdown(editorRef.current) : '';
        },
        selectTextRange: (start: number, end: number) => {
          const editor = editorRef.current;
          if (!editor) return;
          if (lastPropValueRef.current !== undefined && domToMarkdown(editor) !== lastPropValueRef.current) {
            syncMarkdownToDom(lastPropValueRef.current);
          }
          const sel = typeof window !== 'undefined' ? window.getSelection() : null;
          if (!sel) {
            editor.focus();
            return;
          }
          const low = Math.max(0, Math.min(start, end));
          const high = Math.max(low, end);
          const startPoint = resolveDomPositionForMarkdownOffset(editor, low);
          const endPoint = resolveDomPositionForMarkdownOffset(editor, high);
          const range = document.createRange();
          range.setStart(startPoint.node, startPoint.offset);
          range.setEnd(endPoint.node, endPoint.offset);
          editor.focus();
          sel.removeAllRanges();
          sel.addRange(range);
          caretRangeRef.current = range.cloneRange();
        },
      }),
      [insertTokenImpl, syncMarkdownToDom],
    );

    return (
      <div
        ref={containerRef}
        className="wf-prompt-editor-container"
      >
        <div
          ref={editorRef}
          contentEditable={!disabled}
          suppressContentEditableWarning
          className={`wf-prompt-token-editor nowheel nodrag ${
            isExpanded ? 'wf-prompt-token-editor--expanded' : ''
          } ${className}`}
          data-placeholder={placeholder}
          onInput={handleInput}
          onPaste={handlePaste}
          onClick={handleSelectionSnapshot}
          onKeyUp={(e) => {
            if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
              handleSelectionSnapshot();
            }
          }}
          onCompositionStart={() => { composingRef.current = true; setMentionOpen(false); }}
          onCompositionEnd={() => { composingRef.current = false; handleInput(); syncTokenMedia({ allowWhenFocused: true }); }}
          onBlur={() => {
            const selection = window.getSelection();
            if (selection?.rangeCount && editorRef.current?.contains(selection.anchorNode)) caretRangeRef.current = selection.getRangeAt(0).cloneRange();
            // Promote any trailing `@Image1` / `@图片1` once the user leaves the field.
            queueMicrotask(() => {
              if (!editorRef.current || composingRef.current) return;
              if (typeof document !== 'undefined' && document.activeElement === editorRef.current) return;
              syncTokenMedia();
            });
          }}
          onKeyDown={handleKeyDown}
          role="textbox"
          aria-multiline="true"
          aria-disabled={disabled || undefined}
          aria-label={placeholder || 'Prompt 输入'}
        />
        {children}

        {/* 字数统计元数据栏 */}
        <div className="wf-prompt-token-meta-bar" data-testid="wf-prompt-token-meta-bar">
          <span
            className={`wf-prompt-token-meta-count${
              exceeded ? ' wf-prompt-token-meta-count--exceeded' : ''
            }`}
            data-exceeded={exceeded ? 'true' : 'false'}
            role={exceeded ? 'alert' : undefined}
          >
            {displayCount}/{effectiveMaxLength}
          </span>
        </div>

        <MentionPopover
          open={mentionOpen && !disabled}
          position={mentionPosition}
          anchorElement={editorRef.current}
          query={mentionQuery}
          current={currentReferences}
          canvas={canvasReferences}
          onSelect={insertTokenImpl}
          onOpenResourcePicker={onOpenResourcePicker}
          onClose={() => { mentionRangeRef.current = null; setMentionOpen(false); }}
        />
      </div>
    );
  },
);

PromptTokenEditor.displayName = 'PromptTokenEditor';

export default PromptTokenEditor;
