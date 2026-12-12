import type { TrendingBucketOption } from './trending-format.js'

export interface TrendingCapabilities {
  dimensions: {
    region: boolean
    industry: boolean
    views: boolean
    engagement: boolean
    range: boolean
  }
  regionOptions: TrendingBucketOption[]
  industryOptions: TrendingBucketOption[]
  viewOptions: TrendingBucketOption[]
}

export interface TrendingLoadOptions {
  fetchImpl?: typeof fetch
  filters?: Record<string, unknown>
  signal?: AbortSignal
  page?: number
  sourcePath?: string
  sourcePaths?: string[]
  sourcePageSizes?: Record<string, number>
}

export interface TrendingLoadResult {
  status: string
  items: Array<Record<string, unknown>>
  total: number
  page: number
  hasMore: boolean
  reason?: string
}

export declare const TRENDING_LOCAL_PATH: string
export declare const TRENDING_CLOUD_PATH: string
export declare const TRENDING_SOURCE_PATH: string
export declare const DEFAULT_TRENDING_SOURCES: readonly string[]
export declare const TRENDING_SOURCE_PAGE_SIZE: number
export declare const TRENDING_PAGE_QUERY_KEY: string
export declare const DEFAULT_CACHE_TTL_MS: number
export declare const TRENDING_SOURCE_STATUS: Readonly<Record<string, string>>
export declare const EMPTY_CAPABILITIES: TrendingCapabilities

export declare function normalizeTrendingPage(raw: unknown): number
export declare function getTrendingCacheKey(opts?: Record<string, unknown>): string
export declare function getTrendingCache(key: string, nowMs?: number): unknown
export declare function setTrendingCache(key: string, data: unknown, ttlMs?: number, nowMs?: number): void
export declare function clearTrendingCache(): void
export declare function peekTrendingCache(opts?: Record<string, unknown>, nowMs?: number): unknown
export declare function normalizeCoverUrl(raw: unknown): string
export declare function normalizeVideoUrl(raw: unknown): string
export declare function readVideoUrl(row: Record<string, unknown> | null | undefined): string
export declare function readImages(row: Record<string, unknown> | null | undefined): string[]
export declare function getInspirationFingerprints(row: Record<string, unknown> | null | undefined): string[]
export declare function readViews(row: Record<string, unknown> | null | undefined): number | null
export declare function readEngagement(row: Record<string, unknown> | null | undefined): number | null
export declare function readStructure(row: Record<string, unknown> | null | undefined): string
export declare function readAgeDays(value: unknown, nowMs?: number): number | null
export declare function mapSourceItem(row: Record<string, unknown> | null | undefined, nowMs?: number): Record<string, unknown> | null
export declare function deriveViewBuckets(
  items: readonly Record<string, unknown>[],
  buckets?: readonly TrendingBucketOption[],
): TrendingBucketOption[]
export declare function deriveDimensions(items: readonly Record<string, unknown>[]): TrendingCapabilities['dimensions']
export declare function deriveRegionOptions(items: readonly Record<string, unknown>[]): TrendingBucketOption[]
export declare function deriveIndustryOptions(items: readonly Record<string, unknown>[]): TrendingBucketOption[]
export declare function unionOptions(
  previous?: readonly TrendingBucketOption[],
  next?: readonly TrendingBucketOption[],
): TrendingBucketOption[]
export declare function mergeCapabilities(
  previous: TrendingCapabilities,
  items: readonly Record<string, unknown>[],
): TrendingCapabilities
export declare function buildSourceQuery(filters?: Record<string, unknown>): string
export declare function loadTrendingPage(opts?: TrendingLoadOptions): Promise<TrendingLoadResult>
