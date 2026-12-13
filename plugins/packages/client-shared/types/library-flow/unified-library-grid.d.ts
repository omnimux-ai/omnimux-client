import type { ReactElement, ReactNode } from 'react';

export interface UnifiedLibraryGridProps {
  items?: readonly Record<string, unknown>[];
  loading?: boolean;
  loadingMore?: boolean;
  hasMore?: boolean;
  error?: unknown;
  loadMoreError?: unknown;
  emptyText?: string;
  emptyAction?: ReactNode;
  t?: (key: string, fallback?: string) => string;
  attachedIds?: Set<string> | readonly string[];
  selectedId?: string | null;
  onPick?: (item: Record<string, unknown>) => void;
  onAttach?: (item: Record<string, unknown>) => void;
  onLoadMore?: () => void;
  onRetry?: () => void;
  onRetryLoadMore?: () => void;
  renderItem?: (item: Record<string, unknown>, isSelected: boolean) => ReactNode;
  options?: {
    defaultColumns?: number;
    minColWidth?: number;
    maxCols?: number;
    minCols?: number;
    gap?: number;
  };
  className?: string;
  gridClassName?: string;
}

export declare const LIBRARY_FLOW_CSS: string;
export declare function ensureLibraryFlowStyles(doc?: Document | null): void;
export declare function UnifiedLibraryGrid(props: UnifiedLibraryGridProps): ReactElement;
