export declare const DEFAULT_ASPECT_RATIO: number;
export declare const CARD_CHROME_RATIO: number;

export declare function cardRatioOf(card: any): number;
export declare function cardHeightOf(ratio: number): number;

export declare function distributeColumns<T>(
  items: readonly T[],
  columns: number,
  ratioOf?: (item: T) => number,
  heightOf?: (item: T) => number,
): T[][];

export interface ColumnsForWidthOptions {
  minColWidth?: number;
  maxCols?: number;
  minCols?: number;
  gap?: number;
}

export declare function columnsForWidth(
  containerWidth: number,
  options?: ColumnsForWidthOptions,
): number;
