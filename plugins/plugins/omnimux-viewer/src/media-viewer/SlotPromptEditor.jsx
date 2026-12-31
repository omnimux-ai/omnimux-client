/**
 * 图像/视频生成输入框原子胶囊编辑器。
 * 参考无限画布 PromptTokenEditor.tsx 实现：
 * - 粘贴或键入 @Image1 / @图片1 / @Video1 / @音频1 / @素材1 等自动适配为缩略图/图标胶囊；
 * - 未匹配引用与【...】原样保留，不显示阻断警告；
 * - 卡槽增删重排时同步刷新胶囊展示与顺序，支持 @ 呼出联想菜单与 Backspace/Delete 原子删除。
 */

import React, { forwardRef, useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import {
  formatPromptTokenDisplayLabel,
  formatPromptTokenTitle,
  parseSlottedMediaRefs,
  sanitizePromptRefLabel,
} from './prompt-ref-format.js';
import { filterSlotMentionCandidates, parseMarkdownToTokenSegments } from './prompt-token-compiler.js';
import {
  clampSelectionOffsets,
  placeCaretInTextNode,
  removeEmptyAdjacentTextNodes,
} from './prompt-caret-helpers.js';
import { SlotMentionPopover } from './SlotMentionPopover.jsx';

const BLOCK_TAGS = new Set(['DIV', 'P', 'LI', 'BLOCKQUOTE']);
const AT_TRIGGER_RE = /(?:^|(?<![A-Za-z0-9._%+-]))[@＠]((?:参考图片|参考图|图片|图|参考视频|视频|影片|参考音频|音频|声音|音乐|素材|参考|媒体|picture|photo|image|img|pic|video|vid|clip|audio|aud|sound|music|asset|media|ref)\s\d*|[^@＠\s[\]，。、；：！？,;:!?()（）【】]*)$/i;
const SVG_NS = 'http://www.w3.org/2000/svg';

function isSentinelBrBlock(el) {
  return (
    el.childNodes.length === 1
    && el.firstChild?.nodeType === 1
    && el.firstChild.tagName === 'BR'
  );
}

function domToMarkdown(container) {
  if (
    container.childNodes.length === 1
    && container.firstChild?.nodeType === 1
    && container.firstChild.tagName === 'BR'
  ) {
    return '';
  }
  let result = '';
  const nodes = container.childNodes;
  for (let i = 0; i < nodes.length; i += 1) {
    const node = nodes.item(i);
    if (!node) continue;
    if (node.nodeType === 3) {
      result += node.nodeValue ?? '';
    } else if (node.nodeType === 1) {
      if (node.classList.contains('omx-prompt-token')) {
        const raw = node.getAttribute('data-raw');
        if (raw) {
          result += raw;
        } else {
          const nid = node.getAttribute('data-node-id') ?? '';
          const sidx = node.getAttribute('data-slot-index') ?? '0';
          const lbl = sanitizePromptRefLabel(node.getAttribute('data-label') ?? '');
          result += `@ref[${nid}:${sidx}:${lbl}]`;
        }
      } else if (node.tagName === 'BR') {
        result += '\n';
      } else if (BLOCK_TAGS.has(node.tagName)) {
        if (i > 0) result += '\n';
        if (!isSentinelBrBlock(node)) {
          result += domToMarkdown(node);
        }
      } else {
        result += domToMarkdown(node);
      }
    }
  }
  return result;
}

function resolveDomPositionForMarkdownOffset(container, targetOffset) {
  const clamped = Math.max(0, targetOffset);
  let cursor = 0;

  const walk = (parent) => {
    const nodes = parent.childNodes;
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes.item(i);
      if (!node) continue;
      if (node.nodeType === 3) {
        const len = node.nodeValue?.length ?? 0;
        if (clamped <= cursor + len) {
          return { node, offset: clamped - cursor };
        }
        cursor += len;
      } else if (node.nodeType === 1) {
        if (node.classList.contains('omx-prompt-token')) {
          const raw = node.getAttribute('data-raw')
            || `@ref[${node.getAttribute('data-node-id') ?? ''}:${node.getAttribute('data-slot-index') ?? '0'}:${sanitizePromptRefLabel(node.getAttribute('data-label') ?? '')}]`;
          if (clamped <= cursor) return { node: parent, offset: i };
          cursor += raw.length;
          if (clamped <= cursor) return { node: parent, offset: i + 1 };
        } else if (node.tagName === 'BR') {
          if (clamped <= cursor) return { node: parent, offset: i };
          cursor += 1;
          if (clamped <= cursor) return { node: parent, offset: i + 1 };
        } else if (BLOCK_TAGS.has(node.tagName)) {
          if (i > 0) {
            if (clamped <= cursor) return { node: parent, offset: i };
            cursor += 1;
          }
          if (!isSentinelBrBlock(node)) {
            const inner = walk(node);
            if (inner) return inner;
          }
        } else {
          const inner = walk(node);
          if (inner) return inner;
        }
      }
    }
    return null;
  };

  return walk(container) ?? { node: container, offset: container.childNodes.length };
}

function getMarkdownOffsetForDomPoint(container, targetNode, targetOffset) {
  let cursor = 0;

  const walk = (parent) => {
    const nodes = parent.childNodes;
    if (parent === targetNode && targetOffset === 0) return cursor;
    for (let i = 0; i < nodes.length; i += 1) {
      if (parent === targetNode && i === targetOffset) return cursor;
      const node = nodes.item(i);
      if (!node) continue;
      if (node.nodeType === 3) {
        const len = node.nodeValue?.length ?? 0;
        if (node === targetNode) {
          return cursor + Math.max(0, Math.min(targetOffset, len));
        }
        cursor += len;
      } else if (node.nodeType === 1) {
        if (node.classList.contains('omx-prompt-token')) {
          const raw = node.getAttribute('data-raw')
            || `@ref[${node.getAttribute('data-node-id') ?? ''}:${node.getAttribute('data-slot-index') ?? '0'}:${sanitizePromptRefLabel(node.getAttribute('data-label') ?? '')}]`;
          if (node.contains(targetNode)) return cursor + raw.length;
          cursor += raw.length;
        } else if (node.tagName === 'BR') {
          cursor += 1;
        } else if (BLOCK_TAGS.has(node.tagName)) {
          if (i > 0) cursor += 1;
          if (!isSentinelBrBlock(node)) {
            const found = walk(node);
            if (found !== null) return found;
          } else if (node.contains(targetNode)) {
            return cursor;
          }
        } else {
          const found = walk(node);
          if (found !== null) return found;
        }
      }
    }
    if (parent === targetNode && targetOffset >= nodes.length) return cursor;
    return null;
  };

  return walk(container) ?? cursor;
}

function captureMarkdownSelection(editor) {
  if (typeof window === 'undefined' || !window.getSelection) return null;
  const sel = window.getSelection();
  if (!sel || sel.rangeCount === 0) return null;
  const range = sel.getRangeAt(0);
  if (!editor.contains(range.startContainer) || !editor.contains(range.endContainer)) return null;
  const a = getMarkdownOffsetForDomPoint(editor, range.startContainer, range.startOffset);
  const b = getMarkdownOffsetForDomPoint(editor, range.endContainer, range.endOffset);
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

function restoreMarkdownSelection(editor, offsets) {
  if (!offsets || typeof window === 'undefined' || !window.getSelection || !document.createRange) return null;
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

function computeTokenStructureSignature(segments) {
  return segments
    .filter((seg) => seg.type === 'token')
    .map((seg) => `${seg.tokenKind ?? 'node-ref'}:${seg.raw}:${seg.token.nodeId}`)
    .join('|');
}

function readDomTokenStructureSignature(editor) {
  return Array.from(editor.querySelectorAll('.omx-prompt-token'))
    .map((el) => `${el.getAttribute('data-token-kind') ?? 'node-ref'}:${el.getAttribute('data-raw') ?? ''}:${el.getAttribute('data-node-id') ?? ''}`)
    .join('|');
}

function createMaterialIconSvg(materialType) {
  const icon = document.createElementNS(SVG_NS, 'svg');
  icon.setAttribute('class', 'omx-prompt-token__icon');
  icon.setAttribute('viewBox', '0 0 24 24');
  icon.setAttribute('fill', 'none');
  icon.setAttribute('stroke', 'currentColor');
  icon.setAttribute('stroke-width', '1.75');
  icon.setAttribute('stroke-linecap', 'round');
  icon.setAttribute('stroke-linejoin', 'round');
  icon.setAttribute('aria-hidden', 'true');

  if (materialType === 'audio') {
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'M4 10v4M8 7v10M12 4v16M16 7v10M20 10v4');
    icon.appendChild(path);
  } else if (materialType === 'video') {
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '2');
    rect.setAttribute('y', '5');
    rect.setAttribute('width', '14');
    rect.setAttribute('height', '14');
    rect.setAttribute('rx', '2');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'm16 10 6-3v10l-6-3z');
    icon.appendChild(rect);
    icon.appendChild(path);
  } else {
    const rect = document.createElementNS(SVG_NS, 'rect');
    rect.setAttribute('x', '3');
    rect.setAttribute('y', '3');
    rect.setAttribute('width', '18');
    rect.setAttribute('height', '18');
    rect.setAttribute('rx', '2');
    const c = document.createElementNS(SVG_NS, 'circle');
    c.setAttribute('cx', '9');
    c.setAttribute('cy', '9');
    c.setAttribute('r', '2');
    const path = document.createElementNS(SVG_NS, 'path');
    path.setAttribute('d', 'm21 15-3.086-3.086a2 2 0 0 0-2.828 0L6 21');
    icon.appendChild(rect);
    icon.appendChild(c);
    icon.appendChild(path);
  }
  return icon;
}

function createTokenMediaNode(token, displayLabel) {
  if (token.materialType === 'image' && token.mediaUrl) {
    const failedUrl = token.mediaUrl;
    const img = document.createElement('img');
    img.src = failedUrl;
    img.alt = displayLabel;
    img.className = 'omx-prompt-token__thumb';
    img.addEventListener('error', () => {
      const fallback = createMaterialIconSvg('image');
      fallback.setAttribute('data-failed-url', failedUrl);
      img.replaceWith(fallback);
    }, { once: true });
    return img;
  }
  if (token.materialType === 'video' && (token.posterUrl || token.mediaUrl)) {
    if (token.posterUrl) {
      const failedUrl = token.posterUrl;
      const img = document.createElement('img');
      img.src = failedUrl;
      img.alt = displayLabel;
      img.className = 'omx-prompt-token__thumb';
      img.addEventListener('error', () => {
        const fallback = createMaterialIconSvg('video');
        fallback.setAttribute('data-failed-url', failedUrl);
        img.replaceWith(fallback);
      }, { once: true });
      return img;
    }
    const failedUrl = token.mediaUrl;
    const video = document.createElement('video');
    video.src = failedUrl;
    video.muted = true;
    video.playsInline = true;
    video.preload = 'metadata';
    video.setAttribute('aria-hidden', 'true');
    video.className = 'omx-prompt-token__thumb';
    video.addEventListener('error', () => {
      const fallback = createMaterialIconSvg('video');
      fallback.setAttribute('data-failed-url', failedUrl);
      video.replaceWith(fallback);
    }, { once: true });
    return video;
  }
  return createMaterialIconSvg(token.materialType);
}

function createTokenSpan(token, raw, tokenKind = 'node-ref') {
  const displayLabel = formatPromptTokenDisplayLabel(token, 'zh');
  const titleText = formatPromptTokenTitle(token, 'zh');
  const span = document.createElement('span');
  span.className = 'omx-prompt-token';
  span.setAttribute('contenteditable', 'false');
  span.setAttribute('data-token-kind', tokenKind);
  span.setAttribute('data-raw', raw);
  span.setAttribute('data-node-id', token.nodeId);
  span.setAttribute('data-slot-index', String(token.slotIndex));
  span.setAttribute('data-label', token.label);
  span.setAttribute('data-display-label', displayLabel);
  span.setAttribute('data-material-type', token.materialType);
  span.title = titleText;
  span.appendChild(createTokenMediaNode(token, displayLabel));
  const labelSpan = document.createElement('span');
  labelSpan.className = 'omx-prompt-token__label';
  labelSpan.textContent = displayLabel;
  span.appendChild(labelSpan);
  return span;
}

function findAdjacentSibling(node, direction) {
  let cursor = direction === 'prev' ? node?.previousSibling ?? null : node?.nextSibling ?? null;
  while (cursor && cursor.nodeType === 3 && !(cursor.nodeValue?.length)) {
    cursor = direction === 'prev' ? cursor.previousSibling : cursor.nextSibling;
  }
  return cursor;
}

function resolveAtQueryAtSelection(editor, selection) {
  if (!selection || selection.rangeCount === 0 || !document.createRange) return null;
  const range = selection.getRangeAt(0);
  if (!range.collapsed) return null;

  let textNode = null;
  let offset = 0;

  if (range.startContainer.nodeType === 3 && editor.contains(range.startContainer)) {
    textNode = range.startContainer;
    offset = range.startOffset;
  } else if (range.startContainer.nodeType === 1 && editor.contains(range.startContainer) && range.startOffset > 0) {
    const prev = range.startContainer.childNodes.item(range.startOffset - 1);
    if (prev && prev.nodeType === 3) {
      textNode = prev;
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

function measureMentionAnchorRect(range, editor) {
  const clientRect = typeof range?.getClientRects === 'function' ? range.getClientRects()[0] : null;
  const rect = (clientRect && (clientRect.width > 0 || clientRect.height > 0))
    ? clientRect
    : (typeof range?.getBoundingClientRect === 'function' ? range.getBoundingClientRect() : null);
  if (rect && (rect.width > 0 || rect.height > 0)) {
    const lineHeight = rect.height > 0 ? rect.height : 22;
    return { x: rect.left, y: rect.top, bottom: rect.bottom > rect.top ? rect.bottom : rect.top + lineHeight };
  }
  const fallback = typeof editor?.getBoundingClientRect === 'function'
    ? editor.getBoundingClientRect()
    : { left: 16, top: 16 };
  return { x: fallback.left, y: fallback.top, bottom: fallback.top + 22 };
}

export const SlotPromptEditor = forwardRef(function SlotPromptEditor(
  {
    value = '',
    placeholder = '',
    disabled = false,
    className = 'omx-mv-prompt-textarea',
    slotReferences = [],
    onChange,
    onKeyDown,
    onOpenAddAsset,
  },
  forwardedRef,
) {
  const rawId = useId();
  const listboxId = `omx-mv-mention-listbox-${rawId.replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const editorRef = useRef(null);
  const composingRef = useRef(false);
  const mentionRangeRef = useRef(null);
  const caretRangeRef = useRef(null);
  const lastRenderedMarkdownRef = useRef('');
  const lastPropValueRef = useRef(undefined);
  const refsRef = useRef(slotReferences);
  refsRef.current = slotReferences;

  const [mentionOpen, setMentionOpen] = useState(false);
  const [mentionPosition, setMentionPosition] = useState(null);
  const [mentionQuery, setMentionQuery] = useState('');
  const [activeIndex, setActiveIndex] = useState(0);

  const setEditorRef = useCallback((node) => {
    editorRef.current = node;
    if (typeof forwardedRef === 'function') {
      forwardedRef(node);
    } else if (forwardedRef && typeof forwardedRef === 'object') {
      forwardedRef.current = node;
    }
  }, [forwardedRef]);

  const filteredCandidates = useMemo(
    () => filterSlotMentionCandidates(slotReferences, mentionQuery),
    [slotReferences, mentionQuery],
  );

  useEffect(() => {
    setActiveIndex(0);
  }, [mentionOpen, mentionQuery]);

  const closeMention = useCallback(() => {
    mentionRangeRef.current = null;
    setMentionOpen(false);
  }, []);

  useEffect(() => {
    if (disabled && mentionOpen) closeMention();
  }, [disabled, mentionOpen, closeMention]);

  const syncMarkdownToDom = useCallback((md) => {
    const editor = editorRef.current;
    if (!editor) return;
    editor.innerHTML = '';
    const segments = parseMarkdownToTokenSegments(md, refsRef.current);
    for (const seg of segments) {
      if (seg.type === 'text') {
        const lines = seg.text.split('\n');
        lines.forEach((line, idx) => {
          if (idx > 0) editor.appendChild(document.createElement('br'));
          if (line) editor.appendChild(document.createTextNode(line));
        });
      } else {
        editor.appendChild(createTokenSpan(seg.token, seg.raw, seg.tokenKind ?? 'node-ref'));
      }
    }
    lastRenderedMarkdownRef.current = md;
  }, []);

  const syncTokenMedia = useCallback((options = {}) => {
    const editor = editorRef.current;
    if (!editor || composingRef.current) return;
    const refs = refsRef.current;
    const currentMd = domToMarkdown(editor);
    const expectedSegments = parseMarkdownToTokenSegments(currentMd, refs);
    const expectedSig = computeTokenStructureSignature(expectedSegments);
    const domSig = readDomTokenStructureSignature(editor);

    if (expectedSig !== domSig) {
      const isFocused = typeof document !== 'undefined' && document.activeElement === editor;
      const sel = typeof window !== 'undefined' && window.getSelection ? window.getSelection() : null;
      const inActiveAtQuery = isFocused && (mentionOpen || Boolean(resolveAtQueryAtSelection(editor, sel)));
      if (!isFocused || (options.allowWhenFocused && !inActiveAtQuery)) {
        const savedOffsets = isFocused ? captureMarkdownSelection(editor) : null;
        syncMarkdownToDom(currentMd);
        if (isFocused && savedOffsets) {
          const restored = restoreMarkdownSelection(editor, savedOffsets);
          if (restored) caretRangeRef.current = restored.cloneRange();
        }
        return;
      }
    }

    const tokenSpans = Array.from(editor.querySelectorAll('.omx-prompt-token'));
    const tokenSegs = expectedSegments.filter((seg) => seg.type === 'token');
    for (let i = 0; i < tokenSpans.length; i += 1) {
      const span = tokenSpans.at(i);
      const matchedSeg = tokenSegs.at(i);
      const raw = span.getAttribute('data-raw') ?? '';
      const segment = matchedSeg && matchedSeg.raw === raw
        ? matchedSeg
        : parseMarkdownToTokenSegments(raw, refs).at(0);
      if (segment?.type !== 'token') continue;
      const token = segment.token;
      const displayLabel = formatPromptTokenDisplayLabel(token, 'zh');
      const titleText = formatPromptTokenTitle(token, 'zh');
      const labelEl = span.querySelector('.omx-prompt-token__label');
      if (labelEl && labelEl.textContent !== displayLabel) labelEl.textContent = displayLabel;
      if (span.title !== titleText) span.title = titleText;
      span.setAttribute('data-token-kind', segment.tokenKind ?? 'node-ref');
      span.setAttribute('data-slot-index', String(token.slotIndex));
      span.setAttribute('data-display-label', displayLabel);
      const prevMaterialType = span.getAttribute('data-material-type');
      const media = span.querySelector('.omx-prompt-token__thumb, .omx-prompt-token__icon');
      const nextUrl = token.posterUrl || token.mediaUrl || '';
      const mediaTag = media?.tagName?.toUpperCase() || '';
      const sameFailedUrl = mediaTag === 'SVG'
        && prevMaterialType === token.materialType
        && nextUrl
        && media.getAttribute('data-failed-url') === nextUrl;
      if (
        ((mediaTag === 'IMG' && (token.materialType === 'image' || (token.materialType === 'video' && token.posterUrl)))
          || (mediaTag === 'VIDEO' && token.materialType === 'video' && !token.posterUrl))
        && nextUrl
      ) {
        if (media.getAttribute('src') !== nextUrl) media.setAttribute('src', nextUrl);
        if (mediaTag === 'IMG' && media.getAttribute('alt') !== displayLabel) media.setAttribute('alt', displayLabel);
      } else if (
        media
        && !sameFailedUrl
        && ((nextUrl && (token.materialType === 'image' || token.materialType === 'video'))
          || mediaTag === 'IMG'
          || mediaTag === 'VIDEO'
          || prevMaterialType !== token.materialType)
      ) {
        media.replaceWith(createTokenMediaNode(token, displayLabel));
      }
      span.setAttribute('data-material-type', token.materialType);
    }
  }, [mentionOpen, syncMarkdownToDom]);

  useEffect(() => {
    syncTokenMedia({ allowWhenFocused: true });
  }, [syncTokenMedia, slotReferences]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!editor) return;
    if (value === lastPropValueRef.current) return;
    lastPropValueRef.current = value;
    const currentDomMd = domToMarkdown(editor);
    if (value !== currentDomMd) {
      const isFocused = typeof document !== 'undefined' && document.activeElement === editor;
      const savedOffsets = isFocused ? captureMarkdownSelection(editor) : null;
      closeMention();
      syncMarkdownToDom(value);
      if (isFocused && savedOffsets) {
        const clamped = clampSelectionOffsets(savedOffsets, value.length);
        const restored = clamped ? restoreMarkdownSelection(editor, clamped) : null;
        if (restored) caretRangeRef.current = restored.cloneRange();
      }
    } else {
      lastRenderedMarkdownRef.current = value;
    }
  }, [value, closeMention, syncMarkdownToDom]);

  useEffect(() => {
    const editor = editorRef.current;
    if (!mentionOpen || !editor) return undefined;
    const onScroll = () => {
      const range = mentionRangeRef.current;
      if (!range || !editor.contains(range.startContainer)) {
        closeMention();
        return;
      }
      const anchor = measureMentionAnchorRect(range, editor);
      const box = editor.getBoundingClientRect();
      if (anchor.bottom < box.top || anchor.y > box.bottom) {
        closeMention();
        return;
      }
      setMentionPosition(anchor);
    };
    editor.addEventListener('scroll', onScroll, { passive: true });
    return () => editor.removeEventListener('scroll', onScroll);
  }, [mentionOpen, closeMention]);

  const emitMarkdownChange = useCallback((md) => {
    lastRenderedMarkdownRef.current = md;
    lastPropValueRef.current = md;
    onChange?.(md);
  }, [onChange]);

  const handleTokenDelete = useCallback((span) => {
    const editor = editorRef.current;
    if (!editor || disabled) return;
    const parent = span.parentNode;
    if (!parent) return;

    const prev = findAdjacentSibling(span, 'prev');
    const next = findAdjacentSibling(span, 'next');
    if (next && next.nodeType === 3 && (next.nodeValue ?? '').startsWith(' ')) {
      const prevEndsSpace = prev?.nodeType === 3 && /\s$/.test(prev.nodeValue ?? '');
      if (!prev || prevEndsSpace) {
        next.nodeValue = (next.nodeValue ?? '').slice(1);
      }
    }

    const spanIndex = Array.prototype.indexOf.call(parent.childNodes, span);
    span.remove();

    if (typeof window !== 'undefined' && window.getSelection && document.createRange) {
      const caretRange = document.createRange();
      if (prev && prev.nodeType === 3 && parent.contains(prev)) {
        caretRange.setStart(prev, prev.nodeValue?.length ?? 0);
      } else if (next && next.nodeType === 3 && parent.contains(next)) {
        caretRange.setStart(next, 0);
      } else {
        caretRange.setStart(parent, Math.max(0, Math.min(spanIndex, parent.childNodes.length)));
      }
      caretRange.collapse(true);
      const sel = window.getSelection();
      if (sel) {
        sel.removeAllRanges();
        sel.addRange(caretRange);
      }
      caretRangeRef.current = caretRange.cloneRange();
    }

    const nextMd = domToMarkdown(editor);
    if (nextMd === '' && editor.childNodes.length > 0) {
      editor.innerHTML = '';
      caretRangeRef.current = null;
    }
    emitMarkdownChange(nextMd);
  }, [disabled, emitMarkdownChange]);

  const handleInput = useCallback(() => {
    const editor = editorRef.current;
    if (!editor) return;
    const md = domToMarkdown(editor);
    if (md === '' && editor.childNodes.length > 0) {
      editor.innerHTML = '';
    }
    emitMarkdownChange(md);

    if (disabled || composingRef.current) {
      closeMention();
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
        closeMention();
        if (refsRef.current.length > 0 && parseSlottedMediaRefs(md).length > 0) {
          const expectedSegments = parseMarkdownToTokenSegments(md, refsRef.current);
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
    closeMention();
  }, [disabled, emitMarkdownChange, closeMention, syncMarkdownToDom]);

  const handlePaste = useCallback((e) => {
    // 剪贴板包含图片/视频/音频文件时交回父级 MediaViewerComposer 处理入槽。
    const files = Array.from(e.clipboardData?.files || []);
    if (files.some((file) => /^(image|video|audio)\//.test(file?.type || ''))) {
      return;
    }
    if (disabled) {
      e.preventDefault();
      return;
    }
    const plain = e.clipboardData?.getData?.('text/plain');
    if (typeof plain !== 'string') return;
    e.preventDefault();
    const editor = editorRef.current;
    if (!editor || typeof window === 'undefined' || !window.getSelection || !document.createRange) return;
    const sel = window.getSelection();
    const range = sel?.rangeCount ? sel.getRangeAt(0) : null;
    if (!sel || !range || !editor.contains(range.startContainer) || !editor.contains(range.endContainer)) {
      return;
    }
    range.deleteContents();
    const normalizedPlain = plain.replace(/\r\n?/g, '\n');
    const segments = parseMarkdownToTokenSegments(normalizedPlain, refsRef.current);
    const frag = document.createDocumentFragment();
    let lastInserted = null;
    for (const seg of segments) {
      if (seg.type === 'text') {
        const lines = seg.text.split('\n');
        for (let idx = 0; idx < lines.length; idx += 1) {
          const line = lines.at(idx) ?? '';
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
        const tokenSpan = createTokenSpan(seg.token, seg.raw, seg.tokenKind ?? 'node-ref');
        frag.appendChild(tokenSpan);
        lastInserted = tokenSpan;
      }
    }
    range.insertNode(frag);
    if (lastInserted) {
      const nextRange = document.createRange();
      if (lastInserted.nodeType === 3) {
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
  }, [disabled, handleInput]);

  const handleSelectCandidate = useCallback((candidate) => {
    const editor = editorRef.current;
    if (!editor || disabled || !candidate) return;
    const raw = candidate.raw || `@ref[${candidate.nodeId}:${candidate.slotIndex}:${sanitizePromptRefLabel(candidate.label)}]`;
    const tokenSpan = createTokenSpan(candidate, raw, 'node-ref');
    const spaceNode = document.createTextNode(' ');
    let sel = null;

    if (typeof window !== 'undefined' && window.getSelection && document.createRange) {
      sel = window.getSelection();
      const withinEditor = (range) => Boolean(range && editor.contains(range.startContainer) && editor.contains(range.endContainer));
      const mention = mentionOpen ? mentionRangeRef.current : null;
      const active = sel?.rangeCount ? sel.getRangeAt(0) : null;
      const saved = caretRangeRef.current;
      const target = withinEditor(mention) ? mention : withinEditor(active) ? active : withinEditor(saved) ? saved : null;
      const range = target ? target.cloneRange() : null;
      if (sel && range) {
        range.deleteContents();
        range.insertNode(tokenSpan);
        removeEmptyAdjacentTextNodes(tokenSpan);
        if (tokenSpan.nextSibling) {
          tokenSpan.parentNode?.insertBefore(spaceNode, tokenSpan.nextSibling);
        } else {
          tokenSpan.parentNode?.appendChild(spaceNode);
        }
      } else {
        editor.appendChild(tokenSpan);
        editor.appendChild(spaceNode);
      }
    } else {
      editor.appendChild(tokenSpan);
      editor.appendChild(spaceNode);
    }

    emitMarkdownChange(domToMarkdown(editor));
    closeMention();
    if (typeof document !== 'undefined' && document.activeElement !== editor) {
      editor.focus();
    }
    if (sel) {
      const placed = placeCaretInTextNode(document, sel, spaceNode, spaceNode.nodeValue?.length ?? 1);
      if (placed) caretRangeRef.current = placed.cloneRange();
    }
  }, [disabled, mentionOpen, emitMarkdownChange, closeMention]);

  const handleEditorKeyDown = useCallback((e) => {
    if (disabled) {
      e.preventDefault();
      return;
    }
    if (composingRef.current || e.nativeEvent?.isComposing || e.keyCode === 229) return;

    if (mentionOpen) {
      if (e.key === 'Escape') {
        e.preventDefault();
        e.stopPropagation();
        closeMention();
        return;
      }
      if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
        if (filteredCandidates.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          const delta = e.key === 'ArrowDown' ? 1 : -1;
          setActiveIndex((prev) => (prev + delta + filteredCandidates.length) % filteredCandidates.length);
          return;
        }
      }
      if (e.key === 'Home' || e.key === 'End') {
        if (filteredCandidates.length > 0) {
          e.preventDefault();
          e.stopPropagation();
          setActiveIndex(e.key === 'Home' ? 0 : filteredCandidates.length - 1);
          return;
        }
      }
      if (e.key === 'Enter' || e.key === 'Tab') {
        e.preventDefault();
        e.stopPropagation();
        if (filteredCandidates.length > 0) {
          handleSelectCandidate(filteredCandidates.at(activeIndex) ?? filteredCandidates.at(0));
        } else {
          closeMention();
        }
        return;
      }
    }

    onKeyDown?.(e);
    if (e.defaultPrevented) return;

    if ((e.key === 'Backspace' || e.key === 'Delete') && editorRef.current && typeof window !== 'undefined' && window.getSelection) {
      const selection = window.getSelection();
      const range = selection?.rangeCount ? selection.getRangeAt(0) : null;
      if (range?.collapsed) {
        const container = range.startContainer;
        const offset = range.startOffset;
        let candidate = null;
        if (container.nodeType === 3) {
          if (e.key === 'Backspace' && offset === 0) {
            candidate = findAdjacentSibling(container, 'prev');
          } else if (e.key === 'Delete' && offset === (container.nodeValue?.length ?? 0)) {
            candidate = findAdjacentSibling(container, 'next');
          }
        } else {
          const targetIdx = e.key === 'Backspace' ? offset - 1 : offset;
          const rawChild = container.childNodes.item(targetIdx) ?? null;
          if (rawChild && rawChild.nodeType === 3 && !(rawChild.nodeValue?.length)) {
            candidate = findAdjacentSibling(rawChild, e.key === 'Backspace' ? 'prev' : 'next');
          } else {
            candidate = rawChild;
          }
        }
        if (candidate?.nodeType === 1 && candidate.classList.contains('omx-prompt-token')) {
          e.preventDefault();
          handleTokenDelete(candidate);
        }
      }
    }
  }, [disabled, mentionOpen, filteredCandidates, activeIndex, closeMention, handleSelectCandidate, onKeyDown, handleTokenDelete]);

  const handleSelectionSnapshot = useCallback(() => {
    const editor = editorRef.current;
    if (!editor || typeof window === 'undefined' || !window.getSelection) return;
    const selection = window.getSelection();
    if (selection?.rangeCount && editor.contains(selection.anchorNode)) {
      caretRangeRef.current = selection.getRangeAt(0).cloneRange();
    }
    if (mentionOpen && selection && !resolveAtQueryAtSelection(editor, selection)) {
      closeMention();
    }
  }, [mentionOpen, closeMention]);

  const activeOptionId = mentionOpen && !disabled && filteredCandidates[activeIndex]
    ? `${listboxId}-opt-${activeIndex}`
    : undefined;

  return (
    <>
      <div
        ref={setEditorRef}
        contentEditable={!disabled}
        suppressContentEditableWarning
        className={className}
        role="textbox"
        aria-multiline="true"
        aria-disabled={disabled || undefined}
        aria-label={placeholder || '提示词输入框'}
        aria-controls={mentionOpen && !disabled ? listboxId : undefined}
        aria-expanded={mentionOpen && !disabled ? true : undefined}
        aria-activedescendant={activeOptionId}
        data-placeholder={placeholder}
        onInput={handleInput}
        onPaste={handlePaste}
        onClick={handleSelectionSnapshot}
        onKeyUp={(e) => {
          if (['ArrowLeft', 'ArrowRight', 'ArrowUp', 'ArrowDown', 'Home', 'End'].includes(e.key)) {
            handleSelectionSnapshot();
          }
        }}
        onCompositionStart={() => {
          composingRef.current = true;
          closeMention();
        }}
        onCompositionEnd={() => {
          composingRef.current = false;
          handleInput();
          syncTokenMedia({ allowWhenFocused: true });
        }}
        onBlur={() => {
          if (typeof window !== 'undefined' && window.getSelection) {
            const selection = window.getSelection();
            if (selection?.rangeCount && editorRef.current?.contains(selection.anchorNode)) {
              caretRangeRef.current = selection.getRangeAt(0).cloneRange();
            }
          }
          queueMicrotask(() => {
            if (!editorRef.current || composingRef.current) return;
            const active = typeof document !== 'undefined' ? document.activeElement : null;
            if (active === editorRef.current) return;
            if (active?.closest?.('.omx-mv-mention-popover')) {
              return;
            }
            closeMention();
            syncTokenMedia();
          });
        }}
        onKeyDown={handleEditorKeyDown}
      />
      <SlotMentionPopover
        open={mentionOpen && !disabled}
        position={mentionPosition}
        query={mentionQuery}
        items={filteredCandidates}
        activeIndex={activeIndex}
        hasAnySlots={slotReferences.length > 0}
        listboxId={listboxId}
        onHighlightIndex={setActiveIndex}
        onSelect={handleSelectCandidate}
        onOpenAddAsset={onOpenAddAsset}
        onClose={closeMention}
      />
    </>
  );
});

export default SlotPromptEditor;
