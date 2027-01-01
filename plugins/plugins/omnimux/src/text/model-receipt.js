import { OmnimuxError } from '../errors/omnimux-error.js'
import { parseModelAndGroup } from '../../lib/model-contracts.js'

export function requestModelId(value) {
  return parseModelAndGroup(value, { strictSingleAt: true }).modelId
}

export function resolveRequiredModel(request, invalidCode = 'omnimux-invalid-request') {
  if (request.requireModelReceipt === undefined || request.requireModelReceipt === false) return ''
  const model = requestModelId(request.model)
  if (request.requireModelReceipt !== true || !model) {
    throw new OmnimuxError(invalidCode, 'requireModelReceipt must be a boolean and requires an explicit model when enabled')
  }
  return model
}

export function modelReceiptMissing() {
  return new OmnimuxError('omnimux-model-receipt-missing', '当前模型渠道未提供可核对的实际模型回执')
}

export function assertRequestedModel(requiredModel, wireModel) {
  if (requiredModel && requestModelId(wireModel) !== requiredModel) {
    throw new OmnimuxError('omnimux-model-receipt-mismatch', '实际请求的型号与指定型号不一致')
  }
}

export function verifyModelReceipt(requiredModel, wireModel, returnedModels) {
  if (!returnedModels.some((model) => typeof model === 'string' && model.trim())) {
    throw modelReceiptMissing()
  }
  assertRequestedModel(requiredModel, wireModel)
  if (!returnedModels.every((model) => model === requiredModel)) {
    throw new OmnimuxError('omnimux-model-receipt-mismatch', '模型服务回传的型号与指定型号不一致')
  }
  return { requestedModel: requestModelId(wireModel), returnedModel: returnedModels[0] }
}
