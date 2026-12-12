import type { ReactElement } from 'react';

export interface ProductPickerCardProps {
  product: any;
  selected?: boolean;
  typeLabel: string;
  onSelect: (product: any) => void;
  onConfirmSelect?: (product: any) => void;
}

export declare const PRODUCT_CARD_CSS: string;
export declare function ProductPickerCard(props: ProductPickerCardProps): ReactElement;
export declare function ensureProductCardStyles(doc?: Document | null): void;
