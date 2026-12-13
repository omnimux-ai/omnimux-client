import type { ReactElement } from 'react';

export interface UniversalLibraryCardProps {
  card: Record<string, unknown> | null | undefined;
  t?: (key: string, fallback?: string) => string;
  isSelected?: boolean;
  onPick?: (card: Record<string, unknown>) => void;
  onAttach?: (card: Record<string, unknown>) => void;
}

export declare function UniversalLibraryCard(props: UniversalLibraryCardProps): ReactElement | null;
