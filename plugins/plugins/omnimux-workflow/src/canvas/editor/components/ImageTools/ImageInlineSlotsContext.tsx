/**
 * Node-local portal slots context for inline image node tools.
 *
 * Inside `MaterialNode`, tools portal into the node's own `top-bar`, `overlay`,
 * and `bottom-panel` host elements (never `document.body`). When rendered
 * standalone in unit tests without a provider, slots render directly in place.
 * Also coordinates Escape ownership so sub-inputs (e.g. annotate text entry)
 * consume Escape before the inline host closes the whole tool session.
 */

import React, { createContext, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';

export type ImageInlineSlotName = 'top-bar' | 'overlay' | 'bottom-panel';

export type ImageInlineEscapeGuard = (event: KeyboardEvent) => boolean;

export interface ImageInlineSlotsContextValue {
  getSlotEl: (slot: ImageInlineSlotName) => HTMLDivElement | null;
  registerSlotEl: (slot: ImageInlineSlotName, el: HTMLDivElement | null) => void;
  registerEscapeGuard: (guard: ImageInlineEscapeGuard) => () => void;
  shouldHandleEscape: (event: KeyboardEvent) => boolean;
}

const ImageInlineSlotsContext = createContext<ImageInlineSlotsContextValue | null>(null);

export const ImageInlineSlotsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [slots, setSlots] = useState<Partial<Record<ImageInlineSlotName, HTMLDivElement | null>>>({});
  const escapeGuardsRef = useRef<Set<ImageInlineEscapeGuard>>(new Set());

  const registerSlotEl = useCallback((slot: ImageInlineSlotName, el: HTMLDivElement | null) => {
    setSlots((prev) => {
      if (prev[slot] === el) return prev;
      return { ...prev, [slot]: el };
    });
  }, []);

  const getSlotEl = useCallback(
    (slot: ImageInlineSlotName) => slots[slot] ?? null,
    [slots],
  );

  const registerEscapeGuard = useCallback((guard: ImageInlineEscapeGuard) => {
    escapeGuardsRef.current.add(guard);
    return () => {
      escapeGuardsRef.current.delete(guard);
    };
  }, []);

  const shouldHandleEscape = useCallback((event: KeyboardEvent) => {
    for (const guard of escapeGuardsRef.current) {
      if (!guard(event)) return false;
    }
    return true;
  }, []);

  const value = useMemo<ImageInlineSlotsContextValue>(
    () => ({ getSlotEl, registerSlotEl, registerEscapeGuard, shouldHandleEscape }),
    [getSlotEl, registerSlotEl, registerEscapeGuard, shouldHandleEscape],
  );

  return (
    <ImageInlineSlotsContext.Provider value={value}>
      {children}
    </ImageInlineSlotsContext.Provider>
  );
};

export function useImageInlineSlots(): ImageInlineSlotsContextValue | null {
  return useContext(ImageInlineSlotsContext);
}

export interface ImageInlineSlotProps {
  slot: ImageInlineSlotName;
  children: React.ReactNode;
}

export const ImageInlineSlot: React.FC<ImageInlineSlotProps> = ({ slot, children }) => {
  const ctx = useImageInlineSlots();
  if (!ctx) {
    return <div data-image-inline-slot={slot}>{children}</div>;
  }
  const target = ctx.getSlotEl(slot);
  if (!target) return null;
  return createPortal(children, target);
};
