# 共享媒体选择器弹窗组件抽离与角色工作台重构规格（Ref #617）

## 假设

如果在保留既有媒体契约求解与上传守卫逻辑的前提下，把 OmniMux 中枢的选择器弹窗结构样式下沉到共享 UI 套件并统一接入角色工作台参考素材选择器：
1. **共享组件层（`plugins/packages/dsh-ui-kit`）**：新增 `./picker-dialog`、`./picker-primitives` 与 `./picker-dialog-contract` 三个独立子路径入口。`./picker-dialog-contract` 作为零运行期依赖契约真源，定义 1016px 6 列 156px 微卡网格几何（`gap: 16px`）、`.dshUk-Dialog-body` 贴边规则、隐藏底座自带标题栏与关闭按钮等样式规则；`./picker-primitives` 保持零 root/primitives 导入（仅依赖 `react` 与 `react/jsx-runtime`，支持注入宿主 `DialogComponent` 与 `ButtonComponent`），提供 `MediaPickerDialogBase`、外置 36px 圆形 `ModalCloseButton`、`PickerHeaderTabs`、`PickerToolbar`、`PickerFilterPills`、`PickerSearchInput`、`PickerFooterBase`、`PickerEmptyBase`、`PickerAddCard` 与 `PickerCard`；`./picker-dialog` 导出默认绑定 `ModalDialog` 与 `Button` 的完整 `MediaPickerDialog` 封装。
2. **中枢兼容层（`plugins/plugins/omnimux`）**：`ModalCloseButton.jsx`、`picker-dialog/*` 与 `pickerDialogContract.js` 改为薄转发消费 `dsh-ui-kit/picker-primitives` 与 `dsh-ui-kit/picker-dialog-contract`，保持中枢既有变体与全部单测零回归。
3. **角色工作台（`plugins/plugins/omnimux-influencer`）**：`ReferencePickerModal` 从 `dsh-ui-kit/picker-primitives` 导入 `MediaPickerDialogBase` 并显式注入 `dsh-ui-kit` 的 `ModalDialog` 与 `Button`（使 `verify:stages` 与客户端共享一致渲染且保持裸 Node 零 `.css` 导入）；图片槽提供「全部 / 资产库 / 已上传 / 已生成」单层标签，视频槽提供「全部 / 已上传 / 已生成」；网格首位统一入口点击优先调用原生 `pickFile`，当宿主不可用（503 / `hub-unavailable` / `picker-unavailable` / `picker-update-required`）时无缝回退浏览器隐藏 `<input type="file">`，并支持直接拖拽多文件上传；`motionChar` 开启 `multiple` 与剩余配额锁定，通过 `useMotion.addCharacterUrls` 原子批量挂载，其余 7 个非素材选择器弹窗保持原样。

则弹窗宽度、网格密度、亮暗主题 Token 消费、键盘可达性与中枢保持一致，全仓构建、工作区校验及包级回归测试全绿。

## 证伪方式

1. **包构建与导入边界**：在 worktree 运行 `corepack pnpm --dir plugins/packages/dsh-ui-kit check`，确认 `tsc --noEmit`、三入口独立 `tsdown` 构建及 `src/kit-export.test.js` 全过；检查 `lib/picker-primitives.js` 仅导入 `react` 与 `react/jsx-runtime`。
2. **中枢与角色工作台全测**：分别通过 `corepack pnpm --dir plugins --filter omnimux test` 与 `--filter omnimux-influencer test`，验证单选确认、双击快选、搜索与空态、图/视标签切换、多选配额禁用、503 回退浏览器上传与拖拽上传断言生效。
3. **全仓门禁与 Dev 真机实测**：运行 `build:all`、`bundle-lock.mjs`、`workspace-check.mjs --check`、Token/边界/Stage/UI 门禁并同步本地 Dev 宿主，在 `ego-browser` 实测亮暗双主题、1440px 桌面（6 列 1016px、外置关闭按钮可点击）及 390px 窄屏布局。

## 旧标准变更

- `plugins/plugins/omnimux-influencer/src/client/stage-contract.test.js` :: `drives dynamic reference image/video limits, picker accept attrs, recreate intersections, and non-destructive over-limit blocking from Hub contracts`
  - 原断言点击 `.inf-opt-card` 单击卡片即直接选中并关闭弹窗（`.inf-ref-thumb` 立即可见）。
  - 变更理由：`ReferencePickerModal` 已统一迁至 `dsh-ui-kit/picker-dialog` 的 `MediaPickerDialog`（卡片类名 `[role="checkbox"].omx-asset-pick-card`），改为「单击勾选、页脚点确认使用（或双击）提交」，因此同步更新为点击卡片后点击「确认使用」按钮并校验所有 HEIC/AVIF 过滤与超限保护断言不变。
- `plugins/plugins/omnimux/src/client/components/ModalCloseButton.test.js` :: `complies with UI01 exemption comment directly on button tag line`
  - 原断言直接读取 Hub 本地 `ModalCloseButton.jsx` 检查 `exempt-ui01` 注释。
  - 变更理由：`ModalCloseButton.jsx` 已收口为 `dsh-ui-kit/picker-primitives` 的薄重导出，按钮源码与 `exempt-ui01` 注释迁入共享包 `plugins/packages/dsh-ui-kit/src/picker-dialog/ModalCloseButton.tsx`，故调整断言先验证薄重导出存在，再对共享包真源校验 `exempt-ui01` 注释。
- `plugins/plugins/omnimux/src/client/components/ModalCloseButton.test.js` :: `complies with UI03 design token governance without bare color codes`
  - 原断言直接扫描 Hub 本地 `ModalCloseButton.jsx` 的 CSS 字符串与 Token 合规性。
  - 变更理由：样式规则真源随组件统一下沉至 `plugins/packages/dsh-ui-kit/src/picker-dialog/contract.js`（导出为 `MODAL_CLOSE_BUTTON_CSS`），故调整断言对共享包 `ModalCloseButton.tsx` 与 `contract.js` 校验 `--dsw-alias-*` Token 合规且零裸色。
