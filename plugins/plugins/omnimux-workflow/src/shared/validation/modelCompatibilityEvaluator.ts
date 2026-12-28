/**
 * Model input capability resolution — fail-closed facade over the
 * contract-driven compatibility kernel (Issue #466 / W1).
 *
 * Model input capability is resolved ONLY from the Catalog v1.1 DTO
 * (authoritative `models[]` operations, or legacy bucket rows carrying
 * `inputCapability`). Unknown / delisted models and a missing catalog resolve
 * to `undefined`.
 */

import type { MaterialType } from '../canvasTypes.ts';
import type { CapabilityCatalog } from '../api.ts';
import {
  buildContractView,
  deriveMergedInputCapability,
  resolveModelView,
} from './compatKernel.ts';

export interface ModelInputCapability {
  modalities: MaterialType[];
  referenceImages?: { min: number; max: number | null; allowedMimeTypes?: string[]; supportedRoles?: string[] };
  referenceVideos?: { min: number; max: number | null; allowedMimeTypes?: string[]; supportedRoles?: string[] };
  referenceAudios?: { min: number; max: number | null; allowedMimeTypes?: string[]; supportedRoles?: string[] };
}

/** Rows searched when the catalog has no authoritative models[] (legacy DTO). */
type LegacyCatalogBucket = Array<{ id: string; inputCapability?: ModelInputCapability }>;

function findLegacyRowCapability(
  modelId: string,
  catalog: CapabilityCatalog | null | undefined,
): ModelInputCapability | undefined {
  if (!catalog || Array.isArray(catalog.models)) return undefined;
  const buckets: LegacyCatalogBucket[] = [
    (catalog.text ?? []) as LegacyCatalogBucket,
    (catalog.image ?? []) as LegacyCatalogBucket,
    (catalog.video ?? []) as LegacyCatalogBucket,
    (catalog.audio ?? []) as LegacyCatalogBucket,
  ];
  for (const bucket of buckets) {
    const found = bucket.find((item) => item.id === modelId);
    if (found?.inputCapability) return found.inputCapability;
  }
  return undefined;
}

/**
 * Resolve input capability for a model ID from the catalog ONLY.
 *
 * Order: Catalog v1.1 `models[]` (id or wire alias) → merged operation slots;
 * legacy bucket row inputCapability for pre-v1.1 DTOs. No catalog / unknown
 * model → undefined (fail closed).
 */
export function resolveModelInputCapability(
  modelId: string,
  catalog?: CapabilityCatalog | null,
): ModelInputCapability | undefined {
  if (!modelId) return undefined;
  const trimmed = modelId.trim();
  if (!catalog) return undefined;

  const view = buildContractView(catalog);
  const model = resolveModelView(view, trimmed);
  if (model) {
    const merged = deriveMergedInputCapability(model);
    if (merged) {
      return {
        modalities: merged.modalities as MaterialType[],
        ...(merged.referenceImages ? { referenceImages: merged.referenceImages } : {}),
        ...(merged.referenceVideos ? { referenceVideos: merged.referenceVideos } : {}),
        ...(merged.referenceAudios ? { referenceAudios: merged.referenceAudios } : {}),
      };
    }
  }
  return findLegacyRowCapability(trimmed, catalog);
}
