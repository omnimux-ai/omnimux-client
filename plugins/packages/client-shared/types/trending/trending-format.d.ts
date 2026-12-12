export interface TrendingBucketOption {
  value: string
  labelKey?: string
  label?: string
}

export interface TrendingFilterState {
  region: string
  industry: string
  views: string
  engagement: string
  range: string
  sort: string
}

export declare const TRENDING_DATA_VERSION: number
export declare const TRENDING_VIEW_BUCKETS: TrendingBucketOption[]
export declare const TRENDING_ENGAGEMENT_BUCKETS: TrendingBucketOption[]
export declare const TRENDING_RANGES: TrendingBucketOption[]
export declare const TRENDING_SORTS: TrendingBucketOption[]
export declare const TRENDING_ACCENT_COUNT: number

export declare function defaultTrendingFilters(): TrendingFilterState
export declare function formatCompactNumber(value: number): string
export declare function formatEngagementPercent(value: number): string
export declare function filterTrendingVideos<T extends Record<string, unknown>>(
  items: readonly T[] | null | undefined,
  filters?: Partial<TrendingFilterState> | null,
): T[]
export declare function accentIndex(id: string): number
