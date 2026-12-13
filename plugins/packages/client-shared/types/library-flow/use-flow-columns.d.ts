export interface FlowColumnsOptions {
  defaultColumns?: number;
  minColWidth?: number;
  maxCols?: number;
  minCols?: number;
  gap?: number;
}

export declare function useFlowColumns(
  options?: FlowColumnsOptions,
): [(node: HTMLElement | null) => void, number];
