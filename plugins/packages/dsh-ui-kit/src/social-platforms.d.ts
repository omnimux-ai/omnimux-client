export declare const CANONICAL_PLATFORMS: readonly ['tiktok', 'instagram', 'youtube', 'x', 'facebook'];

export type PlatformTone = 'solid' | 'accent';

export interface PlatformMeta {
  readonly id: string;
  readonly label: string;
  readonly color: string;
  readonly tone: PlatformTone;
}

export declare const PLATFORM_BRAND_META: Readonly<Record<string, PlatformMeta>>;

export declare function normalizePlatformId(raw: unknown): string;
export declare function toAnalyticsPlatformId(platform: unknown): string;
export declare function getPlatformMeta(platform: unknown): PlatformMeta;
