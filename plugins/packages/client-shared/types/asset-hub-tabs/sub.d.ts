import type { ReactElement } from 'react';
import type { SharedPrimaryTabId } from './catalog.js';

export interface SharedSubTabsProps {
  activeTab: SharedPrimaryTabId | string;
  currentFilter?: string;
  onFilterChange?: (filterNameZh: string) => void;
  isEn?: boolean;
  variant?: 'pill' | 'underline' | string;
  className?: string;
}

export declare function SharedSubTabs(props: SharedSubTabsProps): ReactElement | null;
