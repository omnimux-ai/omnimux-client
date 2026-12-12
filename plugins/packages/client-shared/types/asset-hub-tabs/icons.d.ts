import type { ReactElement, SVGProps } from 'react';

export interface SharedIconProps extends SVGProps<SVGSVGElement> {
  size?: number;
  className?: string;
}

export interface SharedTabIconProps extends SharedIconProps {
  name: string;
}

export declare function BookOpenIcon(props?: SharedIconProps): ReactElement;
export declare function FolderIcon(props?: SharedIconProps): ReactElement;
export declare function LightbulbIcon(props?: SharedIconProps): ReactElement;
export declare function ShoppingBagIcon(props?: SharedIconProps): ReactElement;
export declare function TrendingUpIcon(props?: SharedIconProps): ReactElement;
export declare function ZapIcon(props?: SharedIconProps): ReactElement;
export declare function FullscreenEnterIcon(props?: SharedIconProps): ReactElement;
export declare function FullscreenExitIcon(props?: SharedIconProps): ReactElement;
export declare function CollapseIcon(props?: SharedIconProps): ReactElement;
export declare function SearchIcon(props?: SharedIconProps): ReactElement;
export declare function UploadIcon(props?: SharedIconProps): ReactElement;
export declare function PlusIcon(props?: SharedIconProps): ReactElement;
export declare function SharedTabIcon(props: SharedTabIconProps): ReactElement | null;
