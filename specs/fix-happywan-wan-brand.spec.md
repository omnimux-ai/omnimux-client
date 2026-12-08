# fix-happywan-wan-brand

- 关联 Issue: `#795`
- 目标：修复 `happywan`（网关 `brand_id: "alibaba"`）在客户端各端选型器、品牌注册表与工作流视觉元数据中归组与展示不一致的问题，使其与 `wan-3.0` 等模型统一合并到单一 `Wan` 品牌组下。

## 假设

当网关返回 `happywan`（`brand_id: "alibaba"`、`brand_name: "Alibaba"`、`display_name: "HappyWan"`、`family: "video"`）时，只要完成以下五处联动映射，客户端所有入口就会将 `happywan` 归入 `Wan` 组并正确渲染规格副标题：
1. Hub 网关目录投影（`familyFor`）将 `alibaba` 品牌下前缀 `happywan` 的模型以及纯前缀 `happywan` 归为 `family: "wan"`，从而使 `familyLabel` 投影为 `"Wan"`。
2. MediaViewer 级联分组（`MediaViewerComposerData.js`）在缺少 `wan` 归一化时对历史/回退输入将 `fam === 'alibaba'` 归一化为 `'wan'`，并在 `BRAND_NAME_MAP` 中映射 `alibaba: 'Wan'`，避免与 `wan-3.0` 拆成两个重名 `"Wan"` 分组。
3. 品牌清单与共享 UI 品牌包（`manifest.json` 与 `dsh-ui-kit/src/model-brands.js`）将 `happywan` 纳入 `alibaba` 模型列表、前缀映射与正则匹配表，使 `resolveModelBrand('happywan') === 'alibaba'`。
4. 工作流视觉映射（`modelVisuals.tsx`）将 `happywan` 映射为 `'480P-1080P / 2-45s'`，同时保持 `wan*` 原有 `'720P-1080P / 5-15s'` 副标题不变。

## 兄弟路径排查

- `plugins/plugins/omnimux/src/catalog/gateway-contract.js`：Hub 目录投影 `familyFor`
- `plugins/plugins/omnimux-viewer/src/media-viewer/MediaViewerComposerData.js`：MediaViewer 级联目录分组 `parseCatalogToCascade`
- `plugins/plugins/omnimux/assets/brands/manifest.json`：插件品牌清单静态匹配表
- `plugins/packages/dsh-ui-kit/src/model-brands.js`：跨插件共享品牌解析包 `MODEL_EXACT_BRANDS` / `BRAND_SPECS` / `BRAND_RULES`
- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/modelVisuals.tsx`：工作流节点模型图标与分辨率时长副标题

## 证伪方式

1. 构建全量插件包后运行覆盖 5 个兄弟路径与跨模块 E2E 的回归测试集，验证正常通过，断言：`happywan` 的 Hub 投影 `family === 'wan'` 且 `familyLabel === 'Wan'`、Workflow `groupPickerCandidates` 将 `wan-3.0` 与 `happywan` 合并在同一个 `'Wan'` 分组、MediaViewer `parseCatalogToCascade` 将两者合并在唯一 `brandId: 'wan'` / `brandName: 'Wan'` 分组、`resolveModelBrand('happywan') === 'alibaba'`、工作流视觉副标题为 `'480P-1080P / 2-45s'`。
2. 在保留测试的前提下临时撤回上述 5 处生产改动并重编构建产物，运行同一测试命令，确认必须因真实业务断言失败（如 `family` 落回 `'alibaba'`、MediaViewer 分组数量变成 2 个或副标题落回 `'720P-1080P / 5-15s'`），而非缺失模块/语法错误。
3. 恢复 5 处生产改动并重新执行全量构建与测试，确认同一命令全部通过。

## 回归验证

### Case 1: Hub 网关目录投影与跨插件级联分组

- 输入范围：包含 `brand_id: "alibaba"` 下 `wan-3.0` 与 `happywan` 的网关 `pricing` 载荷、Workflow 候选面板分组、`MediaViewerComposerData.parseCatalogToCascade`（含无 `familyLabel` 的 `family: "alibaba"` 回退行）以及 `plugins/plugins/omnimux/assets/brands/manifest.json`。
- 性质：`happywan` 在 Hub 投影输出 `family === "wan"` 与 `familyLabel === "Wan"`；Workflow 与 MediaViewer 均将 `wan-3.0` 与 `happywan` 合并到唯一的 `Wan` 分组（分组数严格为 1）；品牌清单中包含且匹配 `happywan`。
- 属性用例：`plugins/scripts/verify-model-brand-hybrid.test.mjs`
- 撤回后失败：撤回 5 处生产改动并重编插件后执行 `node --test` 同命令，`verify-model-brand-hybrid.test.mjs` 抛出 `AssertionError: happywan under alibaba must project to wan family ('alibaba' !== 'wan')`。
- 恢复后通过：恢复生产改动并重编全量插件后，执行 `verify-model-brand-hybrid.test.mjs` 及 10 文件联动测试集，所有跨插件 `Wan` 归组断言与 125 个用例全部通过（`fail=0`）。

### Case 2: MediaViewer 级联目录合并 Wan 品牌

- 输入范围：MediaViewer `parseCatalogToCascade` 同时输入 `{ id: 'wan-3.0', family: 'wan', familyLabel: 'Wan' }`、遗留 `{ id: 'happywan', family: 'alibaba', familyLabel: 'Wan' }` 与无 `familyLabel` 的 `{ id: 'happywan', family: 'alibaba' }`。
- 性质：同一品牌展示名 `"Wan"` 在级联结果中只允许存在 1 个分组（`brandId === 'wan'`），包含 `wan-3.0` 与 `happywan`，且无 `familyLabel` 回退行也必须投影为 `{ brandId: 'wan', brandName: 'Wan' }`。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/media-viewer-composer.test.js`
- 撤回后失败：撤回 5 处生产改动并重编插件后执行 `node --test` 同命令，`media-viewer-composer.test.js` 抛出 `AssertionError: wan-3.0 and happywan must not split into duplicate Wan groups (2 !== 1)`。
- 恢复后通过：恢复生产改动并重编全量插件后，执行 `media-viewer-composer.test.js` 及 10 文件联动测试集，MediaViewer `Wan` 分组归并断言与 125 个用例全部通过（`fail=0`）。

### Case 3: dsh-ui-kit 品牌解析与目录绑定

- 输入范围：`dsh-ui-kit/model-brands` 对 `happywan`、`happywan-1.0`、`model/happywan` 及 `BRAND_CATALOG.alibaba.models` 与 `resolveBrandVisual({ modelId: 'happywan' })` 的解析输入。
- 性质：`happywan` 通过精确键、模型清单和匹配规则解析为规范品牌 `alibaba`，并命中本地 SVG 图标分支（`kind === 'svg'`、`brandId === 'alibaba'`）。
- 属性用例：`plugins/packages/dsh-ui-kit/src/model-brands.test.js`
- 撤回后失败：撤回 5 处生产改动并重编插件后执行 `node --test` 同命令，`model-brands.test.js` 在 `resolveModelBrand('happywan')` 断言处抛出 `AssertionError (null !== 'alibaba')`。
- 恢复后通过：恢复生产改动并重编全量插件后，执行 `model-brands.test.js` 及 10 文件联动测试集，品牌解析与 SVG 图标断言与 125 个用例全部通过（`fail=0`）。

### Case 4: 工作流模型视觉与品牌图标组件回归

- 输入范围：通过 `ModelBrandIcon.hybrid.test.mjs` 原有编译入口得到的 `modelVisuals.getModelVisuals` 与 `ModelBrandIcon`，传入 `happywan`（含 `family: 'wan'` 与仅 `brandId: 'alibaba'` 两种上下文）和 `wan-3.0`。
- 性质：`getModelVisuals('happywan', ...)` 始终输出副标题 `'480P-1080P / 2-45s'`，`<ModelBrandIcon modelId="happywan" brandId="alibaba" />` 渲染 `alibaba` 本地品牌图标，且 `wan-3.0` 仍保持 `'720P-1080P / 5-15s'`。
- 属性用例：`plugins/plugins/omnimux-workflow/src/canvas/ui/ModelBrandIcon.hybrid.test.mjs`
- 撤回后失败：撤回 5 处生产改动并重编插件后执行 `node --test` 同命令，`ModelBrandIcon.hybrid.test.mjs` 在 `happywan` 的副标题断言处抛出 `AssertionError ('720P-1080P / 5-15s' !== '480P-1080P / 2-45s')`。
- 恢复后通过：恢复生产改动并重编全量插件后，执行 `ModelBrandIcon.hybrid.test.mjs` 及 10 文件联动测试集，工作流视觉副标题与图标渲染及 125 个用例全部通过（`fail=0`）。

### Case 5: 工作流候选面板分组与共享品牌图标端到端回归

- 输入范围：Workflow `groupPickerCandidates` 接收 `wan-3.0`、`happywan` 及遗留 `family: 'alibaba'` 的 `happywan-legacy` 候选行，以及 `dsh-ui-kit/model-brands` 对 `happywan` 与 `BRAND_SVGS.alibaba` 的端到端解析。
- 性质：Workflow 候选面板合并输出唯一的 `Wan` 组（`id === 'alibaba'`）含全部 3 个候选行，且 `resolveModelBrand('happywan') === 'alibaba'`、SVG 图标解析为 `alibaba`。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/e2e/modelCascadeMenu-indextts2-brand.e2e.test.mjs`
- 撤回后失败：撤回 5 处生产改动并重编插件后执行 `node --test` 同命令，`modelCascadeMenu-indextts2-brand.e2e.test.mjs` 在 `resolveModelBrand('happywan')` 断言处抛出 `AssertionError (null !== 'alibaba')`。
- 恢复后通过：恢复生产改动并重编全量插件后，执行 `modelCascadeMenu-indextts2-brand.e2e.test.mjs` 及 10 文件联动测试集，端到端回归与 125 个用例全部通过（`fail=0`）。
