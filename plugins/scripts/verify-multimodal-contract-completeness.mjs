#!/usr/bin/env node
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { readBundledSnapshot } from '../plugins/omnimux/src/catalog/cloud/bundled.js';
import { usableSnapshotModels } from '../plugins/omnimux/src/catalog/cloud/view.js';
import { GATEWAY_CONTRACT_SCHEMA_VERSION } from '../plugins/omnimux/src/catalog/gateway-contract.js';
import { array, toMime } from '../plugins/omnimux/src/catalog/gateway-inputs.js';
import { buildModelCatalog } from '../plugins/omnimux/src/catalog/list.js';
import { readCanvasCatalog } from '../plugins/omnimux-workflow/src/workflow/seam/canvasCatalog.ts';
import { deriveSlotLayout, resolveSlotOperation } from '../plugins/omnimux-workflow/src/shared/graph/feedSlot/index.ts';
import { acceptsFeedAsset, remainingSlotCapacity } from '../plugins/omnimux-workflow/src/shared/graph/feedSlot/autoFillSlots.ts';
import { buildUpstreamFingerprint, isSelectableCatalogRow } from '../plugins/omnimux-workflow/src/shared/validation/compatKernel.ts';
import { lineInputMaxByType } from '../plugins/omnimux-workflow/src/shared/validation/lineConstraints.ts';

function imageInputs(op) {
  return array(op.inputs).filter((input) => input?.type === 'image');
}

function verifyImageInput({ raw, input, label, errors }) {
  const min = Math.max(raw.required === true ? 1 : 0, raw.min ?? 0);
  const max = input.max;
  if (input.min !== min || (max !== null && (!Number.isSafeInteger(max) || max < Math.max(min, 1)))
      || (raw.max != null && raw.max !== max)) {
    errors.push(`[IMAGE_SLOT_LIMITS] ${label} 的图片槽 ${raw.slot} 未保留网关必填和数量限制，min=${input.min}，max=${max}`);
  }
  if ((raw.maxSizeMb != null && raw.maxSizeMb !== input.maxSizeMb)
      || ((raw.maxSizeMb != null || raw.maxSizeExclusive != null) && Boolean(raw.maxSizeExclusive) !== Boolean(input.maxSizeExclusive))) {
    errors.push(`[IMAGE_SIZE_MISMATCH] ${label} 的图片槽 ${raw.slot} 未保留网关声明的文件大小上限或边界`);
  }
  const declaredMimes = new Set(array(raw.allowedMimes).map(toMime).filter(Boolean));
  if (declaredMimes.size > 0) {
    const projectedMimes = new Set(array(input.allowedMimes).map(toMime).filter(Boolean));
    if (projectedMimes.size !== declaredMimes.size || !Array.from(declaredMimes).every((mime) => projectedMimes.has(mime))) {
      errors.push(`[IMAGE_MIMES_MISMATCH] ${label} 的图片槽 ${raw.slot} 未保留网关公布的格式范围`);
    }
  }
}

function verifyPrompt({ declaration, operation, label, errors }) {
  for (const raw of array(declaration.inputs)) {
    if (raw?.type !== 'text' || (raw.slot !== 'prompt' && raw.role !== 'prompt')) continue;
    const prompt = array(operation.inputs).find((input) => input.slot === raw.slot && input.role === 'prompt');
    if (!prompt) {
      errors.push(`[PROMPT_SLOT_MISSING] ${label} 缺少网关声明的提示词槽 ${raw.slot}`);
      continue;
    }
    const sources = array(prompt.valueSources);
    if (!sources.includes('local_field') || !sources.includes('upstream_output')) {
      errors.push(`[PROMPT_SOURCES_MISSING] ${label} 的提示词必须支持本地编辑和上游输入`);
    }
    if (prompt.composition?.kind !== 'content_with_instruction') {
      errors.push(`[PROMPT_COMPOSITION_MISSING] ${label} 的提示词缺少内容与指令的组合契约`);
    }
  }
}

export function verifyMultimodalContracts({
  snapshot,
  readCatalog = readCanvasCatalog,
  deriveLayout = deriveSlotLayout,
}) {
  const errors = [];
  const checkedModelIds = [];
  const unsupportedModelIds = [];
  const candidates = [];

  // Select from the gateway declaration before projection so a missing row cannot reduce its own coverage.
  for (const [id, model] of usableSnapshotModels(snapshot)) {
    if (model.contract?.schemaVersion !== GATEWAY_CONTRACT_SCHEMA_VERSION) continue;
    const textOperations = array(model.contract.operations).filter((op) =>
      op?.executable === true && op.output?.type === 'text');
    const operations = textOperations.filter((op) => imageInputs(op).length > 0);
    const liveText = model.contract.family === 'llm' && model.contract.execution_status === 'live';
    if ((liveText || textOperations.length > 0) && array(model.contract.input_modalities).includes('image')
        && operations.length === 0) {
      errors.push(`[GATEWAY_IMAGE_INPUT_MISSING] ${id} 声明支持图片，但没有可接收图片的可执行文本操作`);
    }
    if (operations.length > 0) candidates.push({ id, operations });
  }
  if (candidates.length === 0) {
    return {
      ok: false,
      errors: [...errors, '[NO_MULTIMODAL_MODELS] 网关快照中没有声明图片输入的可执行文本模型'],
      checkedModelIds,
      unsupportedModelIds,
    };
  }

  const hub = buildModelCatalog({ env: {}, snapshot });
  // Unverified models may have complete contracts but are deliberately disabled in the picker.
  const selectable = new Set(hub.text.filter((row) => isSelectableCatalogRow(hub, row.id, 'text')).map((row) => row.id));
  const canvas = readCatalog((name) => name === 'modelCatalog' ? { list: () => hub } : undefined);
  const unavailable = new Set(hub.gateway.adapterUnsupported);
  const canvasRows = new Set(canvas.text.map((row) => row.id));
  const models = new Map(array(canvas.models).map((model) => [model.id, model]));
  const empty = buildUpstreamFingerprint({});

  for (const { id, operations } of candidates) {
    if (unavailable.has(id)) {
      unsupportedModelIds.push(id);
      continue;
    }
    if (!canvasRows.has(id)) {
      errors.push(`[CANVAS_MODEL_MISSING] 画布模型目录缺少网关声明的图文文本模型 ${id}`);
      continue;
    }
    if (isSelectableCatalogRow(canvas, id, 'text') !== selectable.has(id)) {
      errors.push(`[CANVAS_SELECTION_MISMATCH] ${id} 的画布可选状态与中枢目录不一致`);
    }
    const operationId = resolveSlotOperation(canvas, id, undefined, 'text', empty);
    const operation = array(models.get(id)?.operations).find((op) => op.id === operationId && op.listed === true);
    const declaration = operations.find((op) => op.id === operationId || operation?.aliases?.includes(op.id));
    if (!operation || !declaration) {
      errors.push(`[CANVAS_OPERATION_MISSING] ${id} 的空画布未解析到网关声明的图文操作`);
      continue;
    }

    const label = `${id}/${operationId}`;
    const layout = deriveLayout(canvas, id, operationId);
    const lineMax = lineInputMaxByType(hub.models.find((row) => row.id === id))?.image ?? Infinity;
    checkedModelIds.push(id);
    if (layout.preset === 'none' || !layout.addButton) {
      errors.push(`[CANVAS_SLOTS_COLLAPSED] ${label} 的空画布缺少素材布局或添加按钮`);
    }
    for (const raw of imageInputs(declaration)) {
      const role = raw.role || 'reference';
      const input = imageInputs(operation).find((item) => item.slot === raw.slot && item.role === role);
      if (!input) {
        errors.push(`[IMAGE_CONTRACT_MISSING] ${label} 的契约缺少网关声明的图片槽 ${raw.slot}`);
        continue;
      }
      verifyImageInput({ raw, input, label, errors });
      const slot = layout.slots.find((item) => item.slot === input.slot && item.type === 'image' && item.role === role);
      if (!slot || (slot.max !== null && !(slot.max > 0))) {
        errors.push(`[CANVAS_IMAGE_SLOT_MISSING] ${label} 的空画布未提供可用图片槽 ${input.slot}`);
        continue;
      }
      const formats = new Set(array(input.allowedMimes).map(toMime).filter(Boolean));
      const allowed = new Set(array(slot.allowedMimes).map(toMime).filter(Boolean));
      // The projected operation includes the local upload limit when the gateway omits it.
      const limitBytes = input.maxSizeMb * 1024 * 1024;
      const lastAllowedByte = input.maxSizeExclusive ? Math.ceil(limitBytes) - 1 : Math.floor(limitBytes);
      const sizeBytes = Number.isFinite(limitBytes) ? Math.min(1024, lastAllowedByte) : 1024;
      const capacity = remainingSlotCapacity(layout, slot, 0, 0);
      if (slot.min !== input.min || slot.max !== input.max || allowed.size !== formats.size
          || slot.maxSizeMb !== input.maxSizeMb || Boolean(slot.maxSizeExclusive) !== Boolean(input.maxSizeExclusive)
          || sizeBytes < 1
          || capacity < Math.max(1, input.min) || capacity !== Math.min(input.max ?? Infinity, lineMax)
          || !acceptsFeedAsset(slot, { type: 'image', sizeBytes })
          || [...formats].some((mimeType) => !allowed.has(mimeType) || !acceptsFeedAsset(slot, { type: 'image', mimeType, sizeBytes }))) {
        errors.push(`[CANVAS_IMAGE_SLOT_UNUSABLE] ${label} 的空画布图片槽 ${input.slot} 未保留操作的数量、文件大小或可接收格式`);
      }
    }
    verifyPrompt({ declaration, operation, label, errors });
  }

  if (checkedModelIds.length === 0) {
    errors.push('[NO_MULTIMODAL_MODELS] 实际检查了零个模型的卡槽，请核对目录和画布投影');
  }
  return { ok: errors.length === 0, errors, checkedModelIds, unsupportedModelIds };
}

function main() {
  const { snapshot, code } = readBundledSnapshot();
  if (!snapshot) {
    throw new Error(`无法读取随包网关快照 (${code})`);
  }
  const result = verifyMultimodalContracts({ snapshot });
  if (result.unsupportedModelIds.length > 0) {
    console.log(`[verify-multimodal-contract-completeness] 尚无本地适配器的模型：${result.unsupportedModelIds.join(', ')}`);
  }
  if (!result.ok) {
    console.error(`[verify-multimodal-contract-completeness] ${result.errors.join('\n')}`);
    process.exitCode = 1;
    return;
  }
  console.log(`[verify-multimodal-contract-completeness] 已验证 ${result.checkedModelIds.length} 个模型的契约和空画布卡槽`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main();
}
