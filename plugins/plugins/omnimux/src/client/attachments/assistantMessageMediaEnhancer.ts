/**
 * Assistant Message Media Enhancer
 * Observes assistant messages and turn processes in the conversation stream,
 * registers canonical generated media into MediaViewerStore, and mounts tail cards.
 */

import { useEffect } from 'react';
import { getGlobalMediaViewerStore } from '@omnimux/client-shared/media-viewer-store';
import { injectChatMediaTailStyles } from './chat-media-tail-styles.js';
import { currentSessionId } from '../workbench/host-adapter.js';
import {
  DEFAULT_STAGE_FALLBACK_RATIO,
  DEFAULT_STAGE_MAX_RATIO,
  DEFAULT_STAGE_MIN_RATIO,
  DEFAULT_THUMB_FALLBACK_RATIO,
  DEFAULT_THUMB_MAX_RATIO,
  DEFAULT_THUMB_MIN_RATIO,
  DEFAULT_VIDEO_FALLBACK_RATIO,
  clampRatio,
  deduplicateTurnMedia,
  extractFilename,
  extractMediaFromElement,
  isBreakdownOrAnalysisTurn,
  isUserMessageNode,
} from './assistant-media-extract.ts';
import type { AspectRatioClampConfig, DetectedMedia } from './assistant-media-extract.ts';
import { createMediaTailElement } from './assistant-media-tail.ts';

export type { AspectRatioClampConfig, DetectedMedia };

export {
  DEFAULT_STAGE_FALLBACK_RATIO,
  DEFAULT_STAGE_MAX_RATIO,
  DEFAULT_STAGE_MIN_RATIO,
  DEFAULT_THUMB_FALLBACK_RATIO,
  DEFAULT_THUMB_MAX_RATIO,
  DEFAULT_THUMB_MIN_RATIO,
  DEFAULT_VIDEO_FALLBACK_RATIO,
  clampRatio,
  deduplicateTurnMedia,
  extractFilename,
  extractMediaFromElement,
  isBreakdownOrAnalysisTurn,
  isUserMessageNode,
  createMediaTailElement,
};

const ENHANCED_ATTR = 'data-omx-media-enhanced';

// Track URLs and canonical keys that have already triggered auto-opening the right sidebar
const autoOpenedKeys = new Set<string>();

export function markAutoOpened(key: string): void {
  if (key) autoOpenedKeys.add(key);
}

export function hasAutoOpened(key: string): boolean {
  return Boolean(key && autoOpenedKeys.has(key));
}

export function resetAutoOpenedForTests(): void {
  autoOpenedKeys.clear();
}

/**
 * Enhance a conversation Turn:
 * 1. Find all nodes belonging to this turn (including collapsed/hidden tool rows).
 * 2. Extract and deduplicate/normalize generated media.
 * 3. Locate the final assistant answer bubble in this turn.
 * 4. Register media into Global Media Viewer Store (without stealing activeId)
 *    and mount the media tail card onto the bottom of the assistant bubble.
 */
export function enhanceTurnMedia(turnId: string, turnNodes: readonly HTMLElement[], doc: Document = document): boolean {
  if (!turnNodes || turnNodes.length === 0) return false;

  // Check if turn already has an active tail
  const alreadyHasTail = turnNodes.some((node) => node.querySelector('.omx-chat-media-tail'));
  if (alreadyHasTail) return false;

  // 1. Aggregate all media in this turn (scans hidden tool results, image_generate, dshview)
  const rawMedia: DetectedMedia[] = [];

  for (const node of turnNodes) {
    const items = extractMediaFromElement(node);
    rawMedia.push(...items);
  }

  // Deduplicate and normalize multi-source media across this turn
  const allMedia = deduplicateTurnMedia(rawMedia);

  if (allMedia.length === 0) return false;

  // 2. Locate the final assistant answer bubble in this turn（绝不挂到用户气泡）
  let targetBubble: HTMLElement | null = null;
  // Search backward from last node to first
  for (let i = turnNodes.length - 1; i >= 0; i--) {
    const node = turnNodes[i];
    if (isUserMessageNode(node)) continue;
    // Candidate 1: standard bubble inside assistantRow or assistant-step
    const bubbles = node.querySelectorAll<HTMLElement>('div[class*="bubble"]');
    for (let j = bubbles.length - 1; j >= 0; j--) {
      const bubble = bubbles[j];
      if (isUserMessageNode(bubble)) continue;
      targetBubble = bubble;
      break;
    }
    if (targetBubble) break;
    // Candidate 2: node itself is an assistant row or bubble
    if (node.classList.contains('bubble') || node.getAttribute('data-chat-flow-kind') === 'assistant-step') {
      targetBubble = node;
      break;
    }
  }

  if (!targetBubble || isUserMessageNode(targetBubble)) {
    // 尚无助手气泡时不挂尾卡，避免把大预览塞进用户消息
    return false;
  }

  // 3. Register canonical media into Global Media Viewer Store (without overriding activeId)
  const store = getGlobalMediaViewerStore();
  const activeSessionId = currentSessionId();
  const normalizedTurn = typeof turnId === 'string' && /^\d+$/.test(turnId.trim()) ? Number(turnId.trim()) : turnId;

  for (const m of allMedia) {
    if (!m.sessionId && activeSessionId) {
      m.sessionId = activeSessionId;
    }
    m.turn = normalizedTurn;
    m.source = m.source || 'chat';
    const added = store.addMedia({
      url: m.url,
      type: m.type,
      title: m.title,
      sessionId: m.sessionId || activeSessionId,
      turn: normalizedTurn,
      source: m.source,
      ...(m.canonicalKey ? { canonicalKey: m.canonicalKey } : {}),
      ...(m.filename ? { filename: m.filename } : {}),
    });
    m.id = added.id;
  }

  // 4. Mount the media tail to the bottom of the target bubble (outside the collapsed process)
  const tail = createMediaTailElement(allMedia, doc, { turn: normalizedTurn });
  targetBubble.appendChild(tail);
  targetBubble.setAttribute(ENHANCED_ATTR, 'true');

  return true;
}

/**
 * Scan all conversation turns in the container and enhance them
 */
export function scanAndEnhanceTurns(root: ParentNode = (typeof document !== 'undefined' ? document : (null as any))): number {
  if (!root) return 0;
  const targetDoc = (root.nodeType === 9 ? (root as Document) : (root.ownerDocument || (typeof document !== 'undefined' ? document : undefined)));
  if (targetDoc) {
    injectChatMediaTailStyles(targetDoc);
  }

  // Group flowItems by turn
  const flowItems = root.querySelectorAll<HTMLElement>('[data-chat-turn]');
  const turnMap = new Map<string, HTMLElement[]>();

  for (const item of flowItems) {
    const turn = item.getAttribute('data-chat-turn');
    if (!turn) continue;
    if (!turnMap.has(turn)) {
      turnMap.set(turn, []);
    }
    turnMap.get(turn)!.push(item);
  }

  let enhancedCount = 0;
  for (const [turnId, nodes] of turnMap.entries()) {
    if (enhanceTurnMedia(turnId, nodes, targetDoc)) {
      enhancedCount++;
    }
  }

  // Fallback scan: also check individual assistant bubbles that might not have data-chat-turn
  const isolatedBubbles = root.querySelectorAll<HTMLElement>('div[class*="assistantRow"] div[class*="bubble"]:not([data-omx-media-enhanced="true"])');
  for (const bubble of isolatedBubbles) {
    const parentTurn = bubble.closest('[data-chat-turn]');
    if (!parentTurn) {
      const rawMedia = extractMediaFromElement(bubble);
      const media = deduplicateTurnMedia(rawMedia);
      const activeSessionId = currentSessionId();
      for (const m of media) {
        if (!m.sessionId && activeSessionId) m.sessionId = activeSessionId;
      }
      if (media.length > 0 && !bubble.querySelector('.omx-chat-media-tail')) {
        bubble.setAttribute(ENHANCED_ATTR, 'true');
        const tail = createMediaTailElement(media, targetDoc);
        bubble.appendChild(tail);
        enhancedCount++;
      }
    }
  }

  return enhancedCount;
}

/**
 * Install DOM observer to automatically enhance conversation as new tools/images resolve
 */
export function installAssistantMessageMediaEnhancer(targetDoc: Document = (typeof document !== 'undefined' ? document : (null as any))): () => void {
  if (!targetDoc) return () => {};
  injectChatMediaTailStyles(targetDoc);

  let timer: any = null;
  const scheduleScan = () => {
    if (timer) clearTimeout(timer);
    timer = setTimeout(() => {
      scanAndEnhanceTurns(targetDoc);
    }, 120);
  };

  const ObserverClass = targetDoc.defaultView?.MutationObserver || (typeof MutationObserver !== 'undefined' ? MutationObserver : null);
  if (!ObserverClass) {
    scheduleScan();
    return () => {
      if (timer) clearTimeout(timer);
    };
  }

  const observer = new ObserverClass(() => {
    scheduleScan();
  });

  observer.observe(targetDoc.body || targetDoc.documentElement, {
    childList: true,
    subtree: true,
    attributes: true,
    attributeFilter: ['hidden', 'data-turn-process-hidden', 'src'],
  });

  scheduleScan();

  return () => {
    if (timer) clearTimeout(timer);
    observer.disconnect();
  };
}

export function useAssistantMessageMediaEnhancer(): void {
  useEffect(() => {
    if (typeof document === 'undefined') return undefined;
    return installAssistantMessageMediaEnhancer(document);
  }, []);
}
