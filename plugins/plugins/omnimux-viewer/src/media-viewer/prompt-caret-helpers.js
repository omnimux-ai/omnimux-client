/**
 * SlotPromptEditor 纯 DOM 光标与空白节点辅助函数。
 * 保持纯 ESM 导出，供组件与单元测试直接静态导入。
 */

/**
 * 将 markdown 选区偏移量夹紧到 [0, maxLength]；入参非法时返回 null。
 */
export function clampSelectionOffsets(offsets, maxLength) {
  if (
    !offsets
    || typeof offsets.start !== 'number'
    || typeof offsets.end !== 'number'
    || !Number.isFinite(offsets.start)
    || !Number.isFinite(offsets.end)
  ) {
    return null;
  }
  const limit = Math.max(0, Number.isFinite(maxLength) ? maxLength : 0);
  const a = Math.max(0, Math.min(offsets.start, limit));
  const b = Math.max(0, Math.min(offsets.end, limit));
  return { start: Math.min(a, b), end: Math.max(a, b) };
}

/**
 * 移除紧邻目标节点的空文本节点（range.deleteContents + insertNode 后浏览器常在两侧留下 #text("")）。
 */
export function removeEmptyAdjacentTextNodes(node) {
  if (!node) return 0;
  let removed = 0;
  let prev = node.previousSibling ?? null;
  while (prev && prev.nodeType === 3 && !(prev.nodeValue?.length)) {
    const nextPrev = prev.previousSibling ?? null;
    if (typeof prev.remove === 'function') prev.remove();
    else prev.parentNode?.removeChild?.(prev);
    removed += 1;
    prev = nextPrev;
  }
  let next = node.nextSibling ?? null;
  while (next && next.nodeType === 3 && !(next.nodeValue?.length)) {
    const nextAfter = next.nextSibling ?? null;
    if (typeof next.remove === 'function') next.remove();
    else next.parentNode?.removeChild?.(next);
    removed += 1;
    next = nextAfter;
  }
  return removed;
}

/**
 * 将折叠光标显式落在文本节点内部指定偏移处，避免落在父容器元素缝隙上导致客户端矩形为空。
 */
export function placeCaretInTextNode(doc, sel, textNode, offset) {
  if (!doc || typeof doc.createRange !== 'function' || !sel || !textNode || textNode.nodeType !== 3) {
    return null;
  }
  const maxLen = textNode.nodeValue?.length ?? 0;
  const rawOffset = typeof offset === 'number' && Number.isFinite(offset) ? offset : maxLen;
  const clampedOffset = Math.max(0, Math.min(rawOffset, maxLen));
  const range = doc.createRange();
  range.setStart(textNode, clampedOffset);
  range.collapse(true);
  sel.removeAllRanges();
  sel.addRange(range);
  return typeof range.cloneRange === 'function' ? range.cloneRange() : range;
}
