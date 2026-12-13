import type { ReactElement } from 'react';

export interface CreativePresetsModalProps {
  isOpen?: boolean;
  onClose?: () => void;
  t?: (key: string, fallback?: string) => string;
  onSubmitDraft?: (draft: string) => void;
}

export declare function CreativePresetsModal(props: CreativePresetsModalProps): ReactElement | null;
