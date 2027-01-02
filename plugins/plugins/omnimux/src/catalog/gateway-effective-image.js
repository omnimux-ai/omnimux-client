import { array, text } from './gateway-inputs.js'
import { inheritVariantMediaLimits } from './gateway-effective-video.js'

export const SUPPORTED_EFFECTIVE_IMAGE_OPERATIONS = new Set([
  'text_to_image',
  'image_to_image',
  'image_upscale',
  'layer_decomposition',
])

/**
 * Project per-group validated effective image operation variants for a gateway model.
 * Keeps missing upload caps / output formats inherited from the model-level contract
 * without loosening any parameter or cardinality narrowed by the group variant.
 *
 * @param {Record<string, unknown>} groups
 * @param {object | null} localModel
 * @param {object} profiles
 * @param {Record<string, unknown>} contract
 * @param {(op: Record<string, unknown>, localModel: object | null, profiles: object, family: string, opts: object) => { operation?: Record<string, unknown> } | null} toLocalOperation
 */
export function effectiveImageOperations(groups, localModel, profiles, contract, toLocalOperation) {
  return Object.fromEntries(Object.entries(groups).map(([wireGroup, variants]) => [
    wireGroup,
    array(variants).flatMap((raw) => {
      if (!raw || typeof raw !== 'object' || !Array.isArray(raw.inputs)) return []
      const operationId = text(raw.id)
      if (!SUPPORTED_EFFECTIVE_IMAGE_OPERATIONS.has(operationId) || raw.output?.type !== 'image') return []
      const enriched = inheritVariantMediaLimits(raw, contract.operations)
      const mapped = toLocalOperation(enriched, localModel, profiles, 'image', { effective: true })?.operation
      if (!mapped?.listed) return []
      return [mapped]
    }),
  ]))
}
