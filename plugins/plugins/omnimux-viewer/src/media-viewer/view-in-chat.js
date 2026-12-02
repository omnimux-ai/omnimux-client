export const LOCATE_HIGHLIGHT_CLASS = 'omx-chat-locate-highlight';

let activeHighlightEl = null;
let activeHighlightTimer = null;

function isInsideViewer(el) {
  return Boolean(el && typeof el.closest === 'function' && el.closest('.omx-media-viewer'));
}

function splitTokens(raw) {
  if (typeof raw !== 'string' || !raw.trim()) return [];
  return raw.split(',').map((s) => s.trim()).filter(Boolean);
}

function clearActiveHighlight() {
  if (activeHighlightTimer) {
    clearTimeout(activeHighlightTimer);
    activeHighlightTimer = null;
  }
  if (activeHighlightEl && activeHighlightEl.classList) {
    activeHighlightEl.classList.remove(LOCATE_HIGHLIGHT_CLASS);
  }
  activeHighlightEl = null;
}

function ensureConversationPane(win) {
  const wb = win?.__omnimuxWorkbench;
  if (!wb) return;
  try {
    if (typeof wb.ensureConversationVisible === 'function') {
      wb.ensureConversationVisible();
      return;
    }
  } catch {
    // fallback below
  }
  try {
    if (wb.getConversationCollapsed?.() !== false) {
      wb.setConversationCollapsed?.(false);
      wb.setFocus?.('split');
    }
  } catch {
    // ignore workbench unavailability
  }
}

function findTargetElement(doc, { item, lineage }) {
  if (!doc || typeof doc.querySelectorAll !== 'function') return { element: null, matchedBy: '' };
  const itemId = item?.id ? String(item.id) : '';
  const turnVal = lineage?.turn ?? item?.turn;
  const turnStr = turnVal !== undefined && turnVal !== null && String(turnVal) !== '' ? String(turnVal) : '';

  // 1. Exact item id match inside chat tail elements
  if (itemId) {
    for (const el of doc.querySelectorAll('[data-omx-media-id]')) {
      if (isInsideViewer(el)) continue;
      if (el.getAttribute('data-omx-media-id') === itemId) {
        return { element: el, matchedBy: 'media-id' };
      }
    }
    for (const tail of doc.querySelectorAll('[data-omx-media-tail="true"][data-omx-media-ids]')) {
      if (isInsideViewer(tail)) continue;
      if (splitTokens(tail.getAttribute('data-omx-media-ids')).includes(itemId)) {
        return { element: tail, matchedBy: 'media-ids' };
      }
    }
  }

  // 2. Chat media tail stamped with originating turn
  if (turnStr) {
    for (const tail of doc.querySelectorAll('[data-omx-media-tail="true"][data-omx-media-turn]')) {
      if (isInsideViewer(tail)) continue;
      if (tail.getAttribute('data-omx-media-turn') === turnStr) {
        return { element: tail, matchedBy: 'media-turn' };
      }
    }

    // 3. Last visible flow node / assistant step for the turn
    const turnCandidates = [...doc.querySelectorAll('[data-chat-turn]')].filter((el) => {
      if (isInsideViewer(el)) return false;
      if (el.getAttribute('data-chat-turn') !== turnStr) return false;
      if (el.hasAttribute('data-turn-process-hidden') || el.hasAttribute('hidden')) return false;
      return true;
    });
    if (turnCandidates.length > 0) {
      const assistantStep = [...turnCandidates]
        .reverse()
        .find((el) => el.getAttribute('data-chat-flow-kind') === 'assistant-step');
      const targetTurnEl = assistantStep || turnCandidates[turnCandidates.length - 1];
      return { element: targetTurnEl, matchedBy: 'chat-turn' };
    }
  }

  // 4. Direct media URL / filename fallback inside any [data-chat-turn]
  const rawUrl = typeof item?.url === 'string' ? item.url.trim() : '';
  const cleanUrl = rawUrl && !rawUrl.startsWith('data:') ? rawUrl.split('?')[0].split('#')[0] : '';
  const filename = typeof item?.filename === 'string' ? item.filename.trim().toLowerCase() : '';
  if (cleanUrl || filename) {
    for (const turnRoot of doc.querySelectorAll('[data-chat-turn]')) {
      if (isInsideViewer(turnRoot)) continue;
      for (const mediaEl of turnRoot.querySelectorAll('img, video')) {
        const src = (mediaEl.getAttribute('src') || '').trim();
        const normSrc = src && !src.startsWith('data:') ? src.split('?')[0].split('#')[0] : '';
        if (cleanUrl && normSrc && normSrc === cleanUrl) {
          return { element: mediaEl.closest('.omx-chat-media-tail') || turnRoot, matchedBy: 'media-url' };
        }
        if (filename && normSrc.toLowerCase().endsWith(`/${filename}`)) {
          return { element: mediaEl.closest('.omx-chat-media-tail') || turnRoot, matchedBy: 'media-filename' };
        }
      }
    }
  }

  return { element: null, matchedBy: '' };
}

/**
 * Scroll the originating chat message into view and pulse a highlight outline.
 * Success must produce direct visual feedback only (no redundant toast banners).
 *
 * @param {{
 *   item?: Record<string, any> | null,
 *   lineage?: Record<string, any> | null,
 *   doc?: Document,
 *   win?: Window,
 *   highlightMs?: number,
 * }} options
 * @returns {{ ok: boolean, matchedBy?: string, reason?: string, element?: Element }}
 */
export function locateMediaInChat({
  item,
  lineage,
  doc = typeof document !== 'undefined' ? document : undefined,
  win = typeof window !== 'undefined' ? window : undefined,
  highlightMs = 2200,
} = {}) {
  if (!doc) return { ok: false, reason: 'no-document' };

  ensureConversationPane(win);
  const { element, matchedBy } = findTargetElement(doc, { item, lineage });
  if (!element) {
    return { ok: false, reason: 'not-found' };
  }

  const reducedMotion = Boolean(win?.matchMedia?.('(prefers-reduced-motion: reduce)')?.matches);
  if (typeof element.scrollIntoView === 'function') {
    try {
      element.scrollIntoView({ behavior: reducedMotion ? 'auto' : 'smooth', block: 'center' });
    } catch {
      element.scrollIntoView();
    }
  }

  clearActiveHighlight();
  if (element.classList) {
    element.classList.add(LOCATE_HIGHLIGHT_CLASS);
    activeHighlightEl = element;
    activeHighlightTimer = setTimeout(() => {
      clearActiveHighlight();
    }, highlightMs);
  }

  return { ok: true, matchedBy, element };
}

export function resetLocateHighlightForTests() {
  clearActiveHighlight();
}
