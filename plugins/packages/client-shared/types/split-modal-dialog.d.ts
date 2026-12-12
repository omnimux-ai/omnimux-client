import type { ReactElement, ReactNode } from 'react';

export interface SplitModalDialogProps {
  isOpen?: boolean;
  open?: boolean;
  onClose?: () => void;
  ariaLabel?: string;
  leftTitle?: string;
  leftSubtitle?: string;
  leftContent?: ReactNode;
  rightTitle?: string;
  children?: ReactNode;
  footer?: ReactNode;
  className?: string;
  containerClassName?: string;
}

export declare function SplitModalDialog(props: SplitModalDialogProps): ReactElement | null;
