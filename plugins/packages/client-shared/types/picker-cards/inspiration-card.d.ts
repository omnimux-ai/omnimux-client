import type { ReactElement } from 'react';

export interface InspirationPickerCardItem {
  id: string;
  title?: string;
  name?: string;
  previewUrl?: string;
  kind?: string;
  is_local?: boolean;
  [key: string]: unknown;
}

export interface InspirationPickerCardProps {
  item: InspirationPickerCardItem;
  selected?: boolean;
  alreadyAdded?: boolean;
  disabled?: boolean;
  alreadyLabel: string;
  onToggle: (item: InspirationPickerCardItem) => void;
}

export declare const INSPIRATION_CARD_CSS: string;
export declare function InspirationPickerCard(props: InspirationPickerCardProps): ReactElement;
export declare function ensureInspirationCardStyles(doc?: Document | null): void;
