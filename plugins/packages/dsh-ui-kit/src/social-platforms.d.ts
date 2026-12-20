export type PlatformBadgeSurface = 'light' | 'dark' | 'brand' | 'neutral';
export type PlatformBadgeGlyphColor = 'dark' | 'light' | 'inherit';

export interface PlatformIconElement {
  readonly tag: 'path' | 'circle' | 'rect';
  readonly attrs: Readonly<Record<string, string>>;
}

export interface PlatformIconVector {
  readonly viewBox: string;
  readonly elements: readonly PlatformIconElement[];
}

export interface PlatformIconSpec {
  readonly id: string;
  readonly badgeBackground: string | null;
  readonly badgeSurface: PlatformBadgeSurface;
  readonly badgeGlyphColor: PlatformBadgeGlyphColor;
  readonly badgeGlyphScale: number;
  readonly badge: PlatformIconVector;
  readonly mono: PlatformIconVector;
}

export declare const SOCIAL_PLATFORM_ICONS: Readonly<Record<string, PlatformIconSpec>>;
export declare function getPlatformIconSpec(platform: unknown): PlatformIconSpec;

export declare const CANONICAL_PLATFORMS: readonly ['tiktok', 'instagram', 'youtube', 'x', 'facebook'];
export declare const EXTENDED_SOCIAL_PLATFORMS: readonly [
  'tiktok',
  'x',
  'youtube',
  'instagram',
  'facebook',
  'douyin',
  'xhs',
  'kuaishou',
  'wechat-channels',
  'bilibili',
];

export type PlatformTone = 'solid' | 'accent';

export interface PlatformMeta {
  readonly id: string;
  readonly label: string;
  readonly color: string;
  readonly tone: PlatformTone;
}

export declare const PLATFORM_BRAND_META: Readonly<Record<string, PlatformMeta>>;

export declare function normalizePlatformId(raw: unknown): string;
export declare function toSocialPlatformId(raw: unknown): string;
export declare function toContentPlatformId(raw: unknown): string;
export declare function toWorkflowPlatformId(raw: unknown): string;
export declare function toAnalyticsPlatformId(platform: unknown): string;
export declare function getPlatformMeta(platform: unknown): PlatformMeta;

export type PlatformDialect = 'social' | 'content' | 'workflow';

export interface PlatformDetectOptions {
  dialect?: PlatformDialect | undefined;
  allowedPlatforms?: Iterable<string> | undefined;
}

export interface PlatformUrlDetectOptions extends PlatformDetectOptions {
  allowSchemeless?: boolean | undefined;
}

export interface UrlMatchDomainsOptions {
  allowSchemeless?: boolean | undefined;
}

export interface TikTokPostExtractResult {
  id: string;
  kind: 'video' | 'photo';
}

export interface ExtractTikTokPostOptions {
  allowBareId?: boolean | undefined;
  minDigits?: number | undefined;
  maxDigits?: number | undefined;
  bareMinDigits?: number | undefined;
  allowShareParam?: boolean | undefined;
}

export interface ExtractTweetIdOptions {
  allowBareId?: boolean | undefined;
  minDigits?: number | undefined;
  maxDigits?: number | undefined;
  bareMinDigits?: number | undefined;
}

export interface ExtractYouTubeVideoIdOptions {
  allowBareId?: boolean | undefined;
  minLength?: number | undefined;
  maxLength?: number | undefined;
  exactLength?: number | undefined;
  bareMinLength?: number | undefined;
}

export interface ExtractYouTubeChannelIdOptions {
  allowBareId?: boolean | undefined;
  fallbackToRaw?: boolean | undefined;
}

export interface InstagramPostExtractResult {
  type: 'p' | 'reel' | 'reels' | 'tv';
  shortcode: string;
}

export interface ExtractDouyinVideoIdOptions {
  minDigits?: number | undefined;
  maxDigits?: number | undefined;
}

export interface ExtractXhsNoteIdOptions {
  pattern?: RegExp | undefined;
}

export declare const PLATFORM_HOST_DOMAINS: Readonly<Record<string, readonly string[]>>;
export declare function normalizeSocialHostname(raw: unknown): string;
export declare function hostMatchesDomain(hostname: unknown, domain: unknown): boolean;
export declare function urlMatchesDomains(
  rawUrl: unknown,
  domains: readonly string[],
  opts?: UrlMatchDomainsOptions | undefined,
): boolean;
export declare function detectPlatformFromHost(
  hostname: unknown,
  opts?: PlatformDetectOptions | undefined,
): string;
export declare function detectPlatformFromUrl(
  rawUrl: unknown,
  opts?: PlatformUrlDetectOptions | undefined,
): string;
export declare function extractTikTokPost(
  value: unknown,
  opts?: ExtractTikTokPostOptions | undefined,
): TikTokPostExtractResult | null;
export declare function extractTikTokVideoId(
  value: unknown,
  opts?: ExtractTikTokPostOptions | undefined,
): string;
export declare function extractTweetId(
  value: unknown,
  opts?: ExtractTweetIdOptions | undefined,
): string;
export declare function extractYouTubeVideoId(
  value: unknown,
  opts?: ExtractYouTubeVideoIdOptions | undefined,
): string;
export declare function extractYouTubeChannelId(
  value: unknown,
  opts?: ExtractYouTubeChannelIdOptions | undefined,
): string;
export interface ExtractBilibiliVideoResult {
  id: string;
  page: number;
}

export declare function extractInstagramPost(value: unknown): InstagramPostExtractResult | null;
export declare function extractInstagramShortcode(value: unknown): string;
export declare function extractDouyinVideoId(
  value: unknown,
  opts?: ExtractDouyinVideoIdOptions | undefined,
): string;
export declare function extractXhsNoteId(
  value: unknown,
  opts?: ExtractXhsNoteIdOptions | undefined,
): string;
export declare function extractWeChatChannelsCode(value: unknown): string;
export declare function extractKuaishouVideoId(value: unknown): string;
export declare function extractBilibiliVideoId(value: unknown): ExtractBilibiliVideoResult | null;
export declare function isTikTokShortUrl(value: unknown): boolean;
export declare function isDouyinShortUrl(value: unknown): boolean;
export declare function isXhsShortUrl(value: unknown): boolean;
export declare function isKuaishouShortUrl(value: unknown): boolean;
export declare function isBilibiliShortUrl(value: unknown): boolean;
export declare function extractUrlFromShareText(value: unknown): string;
export declare function synthesizedPostUrl(platform: unknown, rawId: unknown): string;
