import type { ReactElement } from 'react';
import type { SharedPrimaryTabId } from './catalog.js';

export interface SharedPrimaryTabsProps {
  activeTab: SharedPrimaryTabId | string;
  onTabChange?: (tabId: SharedPrimaryTabId) => void;
  isEn?: boolean;
  className?: string;
  tabClassName?: string;
  showIcon?: boolean;
  variant?: 'compact' | 'standard' | string;
}

export declare function SharedPrimaryTabs(props: SharedPrimaryTabsProps): ReactElement;
