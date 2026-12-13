import type { ReactElement } from 'react';

export interface AssetPickerCardItem {
  id: string;
  name?: string;
  type?: string;
  description?: string;
  missing_file_count?: number;
  files?: unknown[];
  cover?: any;
  previewUrl?: string;
  [key: string]: unknown;
}

export interface AssetPickerCardProps {
  asset: AssetPickerCardItem;
  selected?: boolean;
  alreadyAdded?: boolean;
  disabled?: boolean;
  typeLabel: string;
  alreadyLabel: string;
  missingLabel: string;
  onToggle: (asset: AssetPickerCardItem) => void;
  onDoubleClick?: (asset: AssetPickerCardItem) => void;
}

export declare const ASSET_CARD_CSS: string;
export declare function AssetPickerCard(props: AssetPickerCardProps): ReactElement;
export declare function ensureAssetCardStyles(doc?: Document | null): void;
