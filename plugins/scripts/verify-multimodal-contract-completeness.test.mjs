import test from 'node:test';
import assert from 'node:assert/strict';
import { readBundledSnapshot } from '../plugins/omnimux/src/catalog/cloud/bundled.js';
import { usableSnapshotModels } from '../plugins/omnimux/src/catalog/cloud/view.js';
import { buildModelCatalog } from '../plugins/omnimux/src/catalog/list.js';
import { readCanvasCatalog } from '../plugins/omnimux-workflow/src/workflow/seam/canvasCatalog.ts';
import { deriveSlotLayout } from '../plugins/omnimux-workflow/src/shared/graph/feedSlot/index.ts';
import { verifyMultimodalContracts } from './verify-multimodal-contract-completeness.mjs';

function bundledSnapshot() {
  const { snapshot, code } = readBundledSnapshot();
  if (!snapshot) throw new Error(`Missing bundled snapshot (${code})`);
  return snapshot;
}

function fixtureModel(snapshot) {
  return Array.from(usableSnapshotModels(snapshot).values()).find((model) =>
    model.contract?.operations?.some((op) =>
      op.id === 'chat' && op.executable === true && op.output?.type === 'text'
      && op.inputs?.some((input) => input.type === 'image' && input.allowedMimes?.length > 0)));
}

function editOperation(model, modelId, change) {
  if (model.id !== modelId) return model;
  return {
    ...model,
    operations: model.operations.map((op) => op.id === 'chat' ? change(op) : op),
  };
}

test('verifyMultimodalContracts: 真实工程文件全量校验通过', () => {
  const result = verifyMultimodalContracts({ snapshot: bundledSnapshot() });

  assert.equal(result.ok, true, `真实契约校验失败: ${result.errors.join('; ')}`);
  assert.ok(result.checkedModelIds?.length > 0, '随包目录必须实际检查至少一个模型');
});

test('verifyMultimodalContracts: 空目录不能通过', () => {
  const snapshot = { ...bundledSnapshot(), models: [] };
  const result = verifyMultimodalContracts({ snapshot });
  assert.equal(result.ok, false, '没有候选模型时不能报告校验通过');
  assert.ok(result.errors.some((message) => message.includes('[NO_MULTIMODAL_MODELS]')));
});

test('verifyMultimodalContracts: 画布漏掉单个网关模型不能通过', () => {
  const snapshot = bundledSnapshot();
  const { id } = fixtureModel(snapshot);
  const result = verifyMultimodalContracts({
    snapshot,
    readCatalog: (getSeam) => {
      const canvas = readCanvasCatalog(getSeam);
      return { ...canvas, text: canvas.text.filter((row) => row.id !== id) };
    },
  });

  assert.equal(result.ok, false, '其他模型仍在时也必须发现单个模型被漏掉');
  assert.ok(result.errors.some((message) => message.includes('[CANVAS_MODEL_MISSING]') && message.includes(id)));
});

test('verifyMultimodalContracts: 拦截多模态缺少 vision operation 或槽位残缺的模型', () => {
  const snapshot = bundledSnapshot();
  const { id } = fixtureModel(snapshot);
  const result = verifyMultimodalContracts({
    snapshot,
    readCatalog: (getSeam) => {
      const canvas = readCanvasCatalog(getSeam);
      return {
        ...canvas,
        models: canvas.models.map((model) => editOperation(model, id, (op) => ({
          ...op,
          inputs: op.inputs.filter((input) => input.type !== 'image'),
        }))),
      };
    },
  });

  assert.equal(result.ok, false, '还可以添加视频或文档时，也必须发现图片槽被漏掉');
  assert.ok(result.errors.some((message) => message.includes('[IMAGE_CONTRACT_MISSING]') && message.includes(id)));
});

test('verifyMultimodalContracts: 拦截画布空态卡槽折叠', () => {
  const snapshot = bundledSnapshot();
  const { id } = fixtureModel(snapshot);
  const result = verifyMultimodalContracts({
    snapshot,
    deriveLayout: (canvas, modelId, operationId) => {
      const layout = deriveSlotLayout(canvas, modelId, operationId);
      if (modelId !== id) return layout;
      return { ...layout, preset: 'none', slots: [], addButton: false };
    },
  });

  assert.equal(result.ok, false, '真实检查器必须拒绝空画布上的折叠布局');
  assert.ok(result.errors.some((message) => message.includes('[CANVAS_SLOTS_COLLAPSED]') && message.includes(id)));
});

test('verifyMultimodalContracts: 图片槽和添加按钮必须分别存在', () => {
  const snapshot = bundledSnapshot();
  const { id } = fixtureModel(snapshot);
  const withoutImage = verifyMultimodalContracts({
    snapshot,
    deriveLayout: (canvas, modelId, operationId) => {
      const layout = deriveSlotLayout(canvas, modelId, operationId);
      return modelId === id ? { ...layout, slots: layout.slots.filter((slot) => slot.type !== 'image') } : layout;
    },
  });
  const withoutAdd = verifyMultimodalContracts({
    snapshot,
    deriveLayout: (canvas, modelId, operationId) => {
      const layout = deriveSlotLayout(canvas, modelId, operationId);
      return modelId === id ? { ...layout, addButton: false } : layout;
    },
  });

  assert.equal(withoutImage.ok, false, '提示词等其他槽位不能替代图片槽');
  assert.ok(withoutImage.errors.some((message) => message.includes('[CANVAS_IMAGE_SLOT_MISSING]') && message.includes(id)));
  assert.equal(withoutAdd.ok, false, '有槽位但没有添加按钮也必须失败');
  assert.ok(withoutAdd.errors.some((message) => message.includes('[CANVAS_SLOTS_COLLAPSED]') && message.includes(id)));
});

test('verifyMultimodalContracts: 图片保留已声明的格式和上下限', () => {
  const snapshot = bundledSnapshot();
  const { id } = fixtureModel(snapshot);
  const result = verifyMultimodalContracts({
    snapshot,
    readCatalog: (getSeam) => {
      const canvas = readCanvasCatalog(getSeam);
      return {
        ...canvas,
        models: canvas.models.map((model) => editOperation(model, id, (op) => ({
          ...op,
          inputs: op.inputs.map((input) => input.type === 'image'
            ? { ...input, min: 1, max: 0, allowedMimes: [] }
            : input),
        }))),
      };
    },
  });

  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes('[IMAGE_SLOT_LIMITS]') && message.includes(id)));
  assert.ok(result.errors.some((message) => message.includes('[IMAGE_MIMES_MISMATCH]') && message.includes(id)));
});

test('verifyMultimodalContracts: 声明的提示词要保留来源和组合方式', () => {
  const snapshot = bundledSnapshot();
  const { id } = fixtureModel(snapshot);
  const result = verifyMultimodalContracts({
    snapshot,
    readCatalog: (getSeam) => {
      const canvas = readCanvasCatalog(getSeam);
      return {
        ...canvas,
        models: canvas.models.map((model) => editOperation(model, id, (op) => ({
          ...op,
          inputs: op.inputs.map((input) => input.role === 'prompt'
            ? { ...input, valueSources: ['local_field'], composition: undefined }
            : input),
        }))),
      };
    },
  });

  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes('[PROMPT_SOURCES_MISSING]') && message.includes(id)));
  assert.ok(result.errors.some((message) => message.includes('[PROMPT_COMPOSITION_MISSING]') && message.includes(id)));
});

test('verifyMultimodalContracts: 目录换代发现新模型并排除下架和纯文本模型', () => {
  const snapshot = bundledSnapshot();
  const source = fixtureModel(snapshot);
  const addedId = 'fixture-unseen-multimodal-text';
  const textOnlyId = 'fixture-plain-text';
  const added = {
    ...source,
    id: addedId,
    displayName: addedId,
    contract: { ...source.contract, model_id: addedId },
  };
  const textOnly = {
    ...added,
    id: textOnlyId,
    displayName: textOnlyId,
    contract: {
      ...added.contract,
      model_id: textOnlyId,
      input_modalities: ['text'],
      operations: added.contract.operations.map((op) => ({
        ...op,
        inputs: op.inputs.filter((input) => input.type === 'text'),
      })),
    },
  };
  const rotated = {
    ...snapshot,
    models: [...snapshot.models.filter((model) => model.id !== source.id), added, textOnly],
  };
  const hub = buildModelCatalog({ env: {}, snapshot: rotated });
  const addedRow = hub.text.find((row) => row.id === addedId);
  const textOnlyRow = hub.text.find((row) => row.id === textOnlyId);
  assert.ok(addedRow?.operations.some((op) => op.aliases?.includes('vision_chat')), '样本经真实中枢生成多模态别名');
  assert.ok(textOnlyRow?.operations.every((op) => !op.aliases?.includes('vision_chat')), '纯文本样本不应声明多模态别名');

  const result = verifyMultimodalContracts({ snapshot: rotated });
  assert.equal(result.ok, true, result.errors.join('\n'));
  assert.ok(result.checkedModelIds?.includes(addedId), '新模型必须实际进入检查');
  assert.equal(result.checkedModelIds.includes(source.id), false);
  assert.equal(result.checkedModelIds.includes(textOnlyId), false);
});

test('verifyMultimodalContracts: 模型仍声明支持图片时，操作丢失图片输入不能缩小检查范围', () => {
  const snapshot = bundledSnapshot();
  const { id } = fixtureModel(snapshot);
  const model = snapshot.models.find((row) => row.id === id);
  assert.ok(model.contract.input_modalities.includes('image'));
  for (const operation of model.contract.operations) {
    operation.inputs = operation.inputs.filter((input) => input.type !== 'image');
  }

  const result = verifyMultimodalContracts({ snapshot });
  assert.equal(result.ok, false, '总表与可执行操作不一致时必须失败');
  assert.ok(result.errors.some((message) => message.includes('[GATEWAY_IMAGE_INPUT_MISSING]') && message.includes(id)));
});

test('verifyMultimodalContracts: 实际布局必须能接收声明的图片，数量限制不能漂移', () => {
  const snapshot = bundledSnapshot();
  const { id } = fixtureModel(snapshot);
  for (const patch of [{ maxSizeMb: 1 / (1024 * 1024) }, { allowedMimes: ['video/mp4'] }, { min: 2, max: 1 }]) {
    const result = verifyMultimodalContracts({
      snapshot,
      deriveLayout: (canvas, modelId, operationId) => {
        const layout = deriveSlotLayout(canvas, modelId, operationId);
        if (modelId !== id) return layout;
        return { ...layout, slots: layout.slots.map((slot) => slot.type === 'image' ? { ...slot, ...patch } : slot) };
      },
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((message) => message.includes('[CANVAS_IMAGE_SLOT_UNUSABLE]') && message.includes(id)));
  }
});

test('verifyMultimodalContracts: 中枢可选模型不可在画布被禁选，未验证模型保留独立契约检查', () => {
  const snapshot = bundledSnapshot();
  const result = verifyMultimodalContracts({
    snapshot,
    readCatalog: (getSeam) => {
      const canvas = readCanvasCatalog(getSeam);
      return { ...canvas, text: canvas.text.map((row) => ({ ...row, selectable: false })) };
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes('[CANVAS_SELECTION_MISMATCH]')));
});

test('verifyMultimodalContracts: 单槽容量为正也不能绕过图片总容量为零的限制', () => {
  const snapshot = bundledSnapshot();
  const { id } = fixtureModel(snapshot);
  const result = verifyMultimodalContracts({
    snapshot,
    deriveLayout: (canvas, modelId, operationId) => {
      const layout = deriveSlotLayout(canvas, modelId, operationId);
      return modelId === id ? { ...layout, inputMaxByType: { ...layout.inputMaxByType, image: 0 } } : layout;
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes('[CANVAS_IMAGE_SLOT_UNUSABLE]') && message.includes(id)));
});

test('verifyMultimodalContracts: 没有限定格式的图片槽也必须容纳非空文件', () => {
  const snapshot = bundledSnapshot();
  const { id } = fixtureModel(snapshot);
  const model = snapshot.models.find((row) => row.id === id);
  for (const op of model.contract.operations) {
    for (const input of op.inputs) if (input.type === 'image') delete input.allowedMimes;
  }
  assert.equal(verifyMultimodalContracts({ snapshot }).ok, true);
  const result = verifyMultimodalContracts({
    snapshot,
    deriveLayout: (canvas, modelId, operationId) => {
      const layout = deriveSlotLayout(canvas, modelId, operationId);
      const slots = layout.slots.map((slot) => slot.type === 'image' && !slot.allowedMimes?.length
        ? { ...slot, maxSizeMb: 0 } : slot);
      return { ...layout, slots };
    },
  });
  assert.equal(result.ok, false);
  assert.ok(result.errors.some((message) => message.includes('[CANVAS_IMAGE_SLOT_UNUSABLE]')));
});

test('verifyMultimodalContracts: 即使操作和布局一致也不能丢失网关的文件大小限制', () => {
  const snapshot = bundledSnapshot();
  const { id } = fixtureModel(snapshot);
  const model = snapshot.models.find((row) => row.id === id);
  const image = model.contract.operations.find((op) => op.id === 'chat').inputs.find((input) => input.type === 'image');
  Object.assign(image, { maxSizeMb: 7, maxSizeExclusive: true });
  assert.equal(verifyMultimodalContracts({ snapshot }).ok, true);
  for (const change of [{ maxSizeMb: 1 }, { maxSizeMb: undefined }, { maxSizeExclusive: false }]) {
    const result = verifyMultimodalContracts({
      snapshot,
      readCatalog: (getSeam) => {
        const canvas = readCanvasCatalog(getSeam);
        return {
          ...canvas,
          models: canvas.models.map((row) => editOperation(row, id, (op) => ({
            ...op,
            inputs: op.inputs.map((input) => input.slot === image.slot ? { ...input, ...change } : input),
          }))),
        };
      },
    });
    assert.equal(result.ok, false);
    assert.ok(result.errors.some((message) => message.includes('[IMAGE_SIZE_MISMATCH]') && message.includes(id)));
  }
});

test('verifyMultimodalContracts: 正数的整行容量也不能擅自缩小多图上限', () => {
  const snapshot = bundledSnapshot();
  const changed = new Set();
  const result = verifyMultimodalContracts({
    snapshot,
    deriveLayout: (canvas, modelId, operationId) => {
      const layout = deriveSlotLayout(canvas, modelId, operationId);
      if (!layout.slots.some((slot) => slot.type === 'image' && slot.max > 1)
          || (layout.inputMaxByType?.image ?? Infinity) <= 1) return layout;
      changed.add(modelId);
      return { ...layout, inputMaxByType: { ...layout.inputMaxByType, image: 1 } };
    },
  });
  assert.ok(changed.size > 0);
  for (const id of changed) {
    assert.ok(result.errors.some((message) => message.includes('[CANVAS_IMAGE_SLOT_UNUSABLE]') && message.includes(id)));
  }
});
