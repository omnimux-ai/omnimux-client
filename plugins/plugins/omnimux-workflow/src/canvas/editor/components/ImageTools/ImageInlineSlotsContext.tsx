/**
 * Node-local portal slots context for inline image node tools.
 *
 * Inside `MaterialNode`, tools portal into the node's own `top-bar`, `overlay`,
 * and `bottom-panel` host elements (never `document.body`). When rendered
 * standalone in unit tests without a provider, slots render directly in place.
 */

import React, { createContext, useCallback, useContext, useMemo, useState } from 'react';
import { createPortal } from 'react-dom';

export type ImageInlineSlotName = 'top-bar' | 'overlay' | 'bottom-panel';

export interface ImageInlineSlotsContextValue {
  getSlotEl: (slot: ImageInlineSlotName) => HTMLDivElement | null;
  registerSlotEl: (slot: ImageInlineSlotName, el: HTMLDivElement | null) => void;
}

const ImageInlineSlotsContext = createContext<ImageInlineSlotsContextValue | null>(null);

export const ImageInlineSlotsProvider: React.FC<{ children: React.ReactNode }> = ({ children }) => {
  const [slots, setSlots] = useState<Partial<Record<ImageInlineSlotName, HTMLDivElement | null>>>({});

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

  const value = useMemo<ImageInlineSlotsContextValue>(
    () => ({ getSlotEl, registerSlotEl }),
    [getSlotEl, registerSlotEl],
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
