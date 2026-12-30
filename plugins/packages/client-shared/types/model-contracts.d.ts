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

export declare function formatOptionLabel(name: string, value: unknown): string;
export declare function formatPriceChip(rate?: number | null): string;
export declare function formatPriceLabel(
  pricing?: FormatPriceLabelPricing | null,
  options?: FormatPriceLabelOptions,
): string;
export declare function formatBillingLabel(billingMode?: string | null): string;
export declare function formatPointsLabel(pointsEstimate?: number | null): string;

export declare function formatCompactVideoDuration(durationSec?: number | null): string | null;

export interface ReferenceDurationAlignmentSchema {
  readonly range?: { readonly min?: number; readonly max?: number; readonly step?: number } | null;
  readonly options?: ReadonlyArray<number | { readonly value?: number | string }> | null;
  readonly allowAuto?: boolean;
}

export interface ResolveReferenceDurationAlignmentInput {
  readonly referenceDurations?: ReadonlyArray<number | null | undefined>;
  readonly durationSchema?: ReferenceDurationAlignmentSchema | null;
  readonly combinedOutputMaxDurationSec?: number | null;
  readonly operationId?: string | null;
  readonly currentDuration?: number | string | null;
}

export type ReferenceDurationAlignmentResult =
  | {
      readonly available: false;
      readonly reason:
        | 'operation_excluded'
        | 'no_reference_video'
        | 'fixed_duration'
        | 'no_numeric_duration';
    }
  | {
      readonly available: true;
      readonly disabled: boolean;
      readonly targetDuration: number | null;
      readonly maxRefDurationSec: number;
      readonly clamped: boolean;
      readonly clampedBy: 'combined_limit' | 'model_max' | null;
      readonly label: string;
      readonly alreadyAligned: boolean;
      readonly reason?: 'combined_limit_exceeded';
      readonly message?: string;
    };

export declare function resolveReferenceDurationAlignment(
  input?: ResolveReferenceDurationAlignmentInput,
): ReferenceDurationAlignmentResult;

export interface EstimateDynamicGenerationPointsInput {
  readonly pricing?: GenerationErrorPricing | null;
  readonly capability?: 'image' | 'video' | 'audio' | string;
  readonly duration?: number | string | null;
  readonly resolution?: string | null;
  readonly quality?: string | null;
  readonly size?: string | null;
  readonly sound?: boolean | string | null;
  readonly count?: number | string | null;
}

export interface DynamicGenerationPointsEstimate {
  readonly kind: 'exact' | 'range' | 'rate';
  readonly points: number | null;
  readonly range?: { readonly min: number; readonly max: number };
  readonly text: string;
  readonly unitSuffix: '' | '/秒';
  readonly billingMode: string;
  readonly durationSec?: number;
}

export declare function estimateDynamicGenerationPoints(
  input?: EstimateDynamicGenerationPointsInput,
): DynamicGenerationPointsEstimate | null;
