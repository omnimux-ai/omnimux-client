# 宫格切分原地圆角选格与底部操作胶囊

## 假设

现有 `omnimux-workflow` 在「宫格切分」菜单选择 `2×2`/`3×3`/`4×4`/`5×5` 或自定义行列后会直接盲目切出全部切片节点，缺少切前子集勾选、创建分镜组及带实时超分参数的输出动作。本 PR 按 #1602 第 3 步引入 `grid_split` 内联模式，在原节点卡片 `overlay` 槽位展示可选圆角分格覆层，在 `bottom-panel` 槽位展示单行操作胶囊（`× 宫格切分 | 已选择 N 项 | 创建分镜组 | 高清放大 v | 发送到画布`），并与实时目录 `listImageUpscaleModels` 联动。

## 证伪方式

1. `gridSplitPlanner.test.mjs` 验证 `selectedIndices` 过滤、空选集返回空计划、`createGroup: true` 将父分组节点置顶并转为相对坐标，以及奇数分辨率零缝隙切分不变量。
2. `ImageGridSplitOverlay.test.mjs` 在 JSDOM 验证零 `.wf-imgtool-backdrop`、点击选格更新「已选择 N 项」、`N === 0` 时禁用输出按钮、`高清放大` 下拉按实时目录启用/禁用、下拉打开时首次 `Escape` 仅收起菜单不退出切分态。
3. `typecheck`、`omnimux-workflow` build、`group-operation-compat.e2e.test.mjs`、`verify:dsw-tokens`、`guard:popover`、`verify-anti-slop.test.mjs` 与 `prepush:check` 全绿。

## 免调研声明

本 PR 为 #1602 八步拆分规划中的第 3 步，沿用已合入的 `specs/img-tools-inline-carrier-foundation.spec.md`（PR #1611）与 `specs/img-tools-inline-crop-annotate.spec.md`（PR #1643）决策及 `https://www.libtv.com` 实机交互基准，不新增外部依赖、不改变公共网关协议。
