export declare function resolveSkillCover(cover: unknown, coverIndex?: number): string;
export declare function normalizeAssetItem(row: unknown): Record<string, unknown> | null;
export declare function normalizeInspirationItem(row: unknown): Record<string, unknown> | null;
export declare function normalizeProductItem(row: unknown): Record<string, unknown> | null;
export declare function normalizeTrendingItem(row: unknown): Record<string, unknown> | null;
export declare function normalizeSkillItem(row: unknown): Record<string, unknown> | null;
export declare function normalizeFeaturedItem(row: unknown): Record<string, unknown> | null;
export declare function loadAssetHubData(
  tab: string,
  options?: {
    subCategory?: string;
    searchQuery?: string;
    page?: number;
    pageSize?: number;
    fetchImpl?: typeof fetch;
    signal?: AbortSignal;
    [key: string]: unknown;
  },
): Promise<Record<string, unknown>[]>;
export declare const FILTER_PILL_ENUM_MAP: Readonly<Record<string, readonly string[]>>;
export declare function filterAssetHubItems(
  items: readonly Record<string, unknown>[],
  filterPill?: string,
  searchQuery?: string,
): Record<string, unknown>[];
export declare function adaptCardToAttachmentPayload(card: unknown): Record<string, unknown> | null;
