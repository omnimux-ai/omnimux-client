export declare const LEGACY_OPERATION_MAP: Readonly<Record<string, string>>;
export declare function mapLegacyOperation(raw: string | undefined | null): string;

export declare const BYOK_DEFAULT_BADGE: string;

export interface ByokProviderDisplayEntry {
  readonly id: string;
  readonly label: string;
  readonly badge: string;
  readonly chipLabel: string;
  readonly provider: 'fal-ai' | 'openai' | 'custom-http';
}

export declare const BYOK_PROVIDER_DISPLAY_MAP: Readonly<Record<string, ByokProviderDisplayEntry>>;

export interface ParseModelAndGroupOptions {
  readonly strictSingleAt?: boolean;
  readonly normalizeModelId?: (modelId: string) => string;
}

export declare function parseModelAndGroup(
  input?: unknown,
  options?: ParseModelAndGroupOptions,
): { modelId: string; group: string | null };

export type ChannelStrategy = 'auto' | 'cost_first' | 'stability_first';

export interface ChannelRoutingIntent {
  readonly channelGroupId: string | undefined;
  readonly allowedGroups: string[];
  readonly requestedGroups: string[];
  readonly strategy: ChannelStrategy | undefined;
  readonly sourceType: unknown;
  readonly pinnedGroup: string | undefined;
}

export interface ChannelRouteOption {
  readonly id: string;
  readonly wireGroup?: string;
  readonly default?: boolean;
  readonly category?: string;
  readonly sourceType?: string;
  readonly isAvailable?: boolean;
  readonly enabled?: boolean;
}

export declare function readChannelRouting(routing: unknown, inlineGroup?: string | null): ChannelRoutingIntent;
export declare function isByokGroup(
  groupOrId?: string | { readonly id?: string; readonly category?: string; readonly sourceType?: string } | null,
): boolean;
export declare function isChannelGroupAvailable(group: Pick<ChannelRouteOption, 'enabled' | 'isAvailable'>): boolean;
export declare function findDefaultChannelGroup<T extends ChannelRouteOption>(groups: readonly T[]): T | undefined;
export declare function findSelectedChannelGroup<T extends ChannelRouteOption>(
  groups: readonly T[],
  routing: unknown,
  inlineGroup?: string | null,
  requireConsistentSelection?: boolean,
): T | undefined;

export declare const MAX_GENERATION_ERROR_OPERATIONS: number;
export declare const MAX_GENERATION_ERROR_SUGGESTED_GROUPS: number;
export declare const MAX_GENERATION_ERROR_DEPTH: number;
export declare const IGNORED_GENERATION_WRAPPER_CODES: ReadonlySet<string>;
export type QuoteKind = 'fixed' | 'linear' | 'tiered' | 'token' | 'dynamic';
export declare const ALLOWED_QUOTE_KINDS: ReadonlySet<QuoteKind>;

export interface GenerationErrorNumericRange {
  min: number;
  max: number;
}

export interface GenerationErrorPricingTier {
  tier?: string;
  when: Record<string, string>;
  unitUsd: number;
  points: number;
}

export interface GenerationErrorPricing {
  billingMode?: string;
  unitPriceUsd?: number | null;
  groupRatio?: number | null;
  pointsEstimate?: number | null;
  pointsNote?: string;
  quoteKind?: QuoteKind;
  quoteUnit?: string;
  effectiveUnitPriceUsd?: number | null;
  pointsRange?: GenerationErrorNumericRange;
  unitPriceRangeUsd?: GenerationErrorNumericRange;
  tiers?: GenerationErrorPricingTier[];
  tokenRates?: Record<string, number>;
  discountRate?: number | null;
  priceRatio?: number | null;
  sortWeight?: number;
}

export interface GenerationErrorOperationEntry {
  id: string;
  label: string;
  labelEn?: string;
}

export interface GenerationErrorSuggestedGroupEntry {
  id: string;
  label: string;
  wireGroup?: string;
  badge?: string;
  default?: boolean;
  pricing?: GenerationErrorPricing;
  supportedOperations?: GenerationErrorOperationEntry[];
}

export interface GenerationErrorRecord {
  code?: string;
  model?: string;
  group?: string;
  groupLabel?: string;
  operation?: string;
  operationLabel?: string;
  supportedOperations?: GenerationErrorOperationEntry[];
  suggestedGroups?: GenerationErrorSuggestedGroupEntry[];
  pricing?: GenerationErrorPricing;
}

export interface GenerationErrorLabelOptions {
  readonly resolveLabel?: (id: string) => string | undefined;
  readonly resolveLabelEn?: (id: string, label: string) => string | undefined;
  readonly resolveOperationLabel?: (id: string) => string | undefined;
}

export declare function parseJsonEnvelope(value: unknown): unknown;
export declare function sanitizeGenerationPricing(raw: unknown): GenerationErrorPricing | undefined;
export declare function parseGenerationOperationsList(
  raw: unknown,
  options?: Pick<GenerationErrorLabelOptions, 'resolveLabel' | 'resolveLabelEn'>,
): GenerationErrorOperationEntry[] | undefined;
export declare function parseGenerationSuggestedGroups(
  raw: unknown,
  options?: Pick<GenerationErrorLabelOptions, 'resolveLabel' | 'resolveLabelEn'>,
): GenerationErrorSuggestedGroupEntry[] | undefined;
export declare function extractGenerationErrorRecord(
  raw: unknown,
  options?: GenerationErrorLabelOptions,
): GenerationErrorRecord | undefined;

export interface FormatPriceLabelPricing {
  readonly pointsEstimate?: number | null;
  readonly pointsRange?: { readonly min?: number; readonly max?: number } | null;
  readonly pointsNote?: string | null;
  readonly priceRatio?: number | null;
}

export interface FormatPriceLabelOptions {
  readonly emptyLabel?: string;
}

export interface ChannelGroupDisplayLabelContext {
  readonly modelId?: string | null;
  readonly modelName?: string | null;
  readonly brandName?: string | null;
  readonly family?: string | null;
}

export declare function formatChannelGroupDisplayLabel(
  label?: string | null,
  modelContext?: ChannelGroupDisplayLabelContext,
): string;
export declare function formatOptionLabel(name: string, value: unknown): string;
export declare function formatPriceChip(rate?: number | null): string;
export declare function formatPriceLabel(
  pricing?: FormatPriceLabelPricing | null,
  options?: FormatPriceLabelOptions,
): string;
export declare function formatBillingLabel(billingMode?: string | null): string;
export declare function formatPointsLabel(pointsEstimate?: number | null): string;

export declare const CORE_CURATED_MEDIA_PARAMS: Readonly<{
  readonly image: readonly string[];
  readonly video: readonly string[];
}>;
export declare const KNOWN_DEFERRED_ADVANCED_PARAMS: Readonly<{
  readonly image: readonly string[];
  readonly video: readonly string[];
}>;
export declare const IMAGE_QUALITY_POPOVER_LABELS: Readonly<Record<string, string>>;
export declare const IMAGE_QUALITY_SUMMARY_LABELS: Readonly<Record<string, string>>;
export declare const IMAGE_BACKGROUND_LABELS: Readonly<Record<string, string>>;
export declare function formatImageQualityLabel(
  value: string,
  rawLabel?: string,
  mode?: 'popover' | 'summary',
): string;
export declare function formatImageBackgroundLabel(value: string, rawLabel?: string): string;
export declare function formatOutputFormatLabel(value: unknown): string;

export interface SharedAspectRatioGeometry {
  readonly ratio: string;
  readonly label: string;
  readonly width: number;
  readonly height: number;
  readonly rectWidth: number;
  readonly rectHeight: number;
  readonly x: number;
  readonly y: number;
  readonly rx: number;
  readonly ry: number;
  readonly strokeWidth: number;
  readonly strokeDasharray?: string;
  readonly isDashed: boolean;
  readonly viewBox: string;
}

export declare const DEFAULT_ASPECT_RATIO_GEOMETRY: SharedAspectRatioGeometry;
export declare const ASPECT_RATIO_GEOMETRIES: Readonly<Record<string, SharedAspectRatioGeometry>>;
export declare const SUPPORTED_ASPECT_RATIOS: readonly string[];
export declare function getAspectRatioGeometry(ratio: string): SharedAspectRatioGeometry;
export declare function getAspectRatioCssBox(
  ratio: string,
  boxSize?: number,
): { width: number; height: number; isDashed: boolean };

export declare const USD_TO_POINTS_RATE: number;
export declare const POINTS_REFERENCE_SECONDS: number;
export interface EstimatedMediaCost {
  readonly mode: 'exact' | 'range' | 'rate' | 'note';
  readonly points?: number;
  readonly min?: number;
  readonly max?: number;
  readonly text: string;
  readonly suffix?: string;
}
export declare function formatEstimatedPoints(points: number): string;
export declare function estimateChannelMediaCost(input?: {
  readonly pricing?: FormatPriceLabelPricing & {
    readonly quoteKind?: QuoteKind;
    readonly quoteUnit?: string;
    readonly billingMode?: string;
    readonly effectiveUnitPriceUsd?: number | null;
    readonly tiers?: readonly GenerationErrorPricingTier[];
  } | null;
  readonly points?: number | null;
  readonly kind?: 'image' | 'video';
  readonly count?: number | string | null;
  readonly duration?: number | string | null;
  readonly dimensions?: Readonly<Record<string, unknown>>;
}): EstimatedMediaCost | null;

export interface ReferenceDurationAlignmentInput {
  readonly referenceDurations?: readonly (number | null | undefined)[];
  readonly durationSchema?: {
    readonly range?: { readonly min?: number; readonly max?: number; readonly step?: number } | null;
    readonly options?: readonly (number | { readonly value?: number | string })[] | null;
    readonly allowAuto?: boolean;
  } | null;
  readonly combinedOutputMaxDurationSec?: number | null;
  readonly operationId?: string | null;
  readonly currentDuration?: number | string | null;
}

export interface ReferenceDurationAlignment {
  readonly available: boolean;
  readonly disabled?: boolean;
  readonly targetDuration?: number | null;
  readonly maxRefDurationSec?: number;
  readonly clamped?: boolean;
  readonly clampedBy?: 'model_max' | 'combined_limit' | null;
  readonly label?: string;
  readonly alreadyAligned?: boolean;
  readonly reason?:
    | 'operation_excluded'
    | 'no_reference_video'
    | 'no_numeric_duration'
    | 'fixed_duration'
    | 'combined_limit_exceeded';
  readonly message?: string;
}

export declare function formatCompactVideoDuration(durationSec?: number | null): string | null;
export declare function resolveReferenceDurationAlignment(
  input?: ReferenceDurationAlignmentInput,
): ReferenceDurationAlignment;
