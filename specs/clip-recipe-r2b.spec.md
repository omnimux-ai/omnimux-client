# Spec: 单配方多商品批量套拍队列 (R2b, #514) 与 R2a 弹窗微调

## 问题与目标

当创作者已经持有或反向导出了一份可复用复刻配方（`omnimux.replication-recipe/v0.1`）后，电商营销场景常需将该配方套用到一批商品（多 SKU / 季节新品），当前缺乏统一的跨插件批处理引擎与监控界面：
1. `omnimux-clip` 与 `omnimux-products` 之间缺少受控的只读服务接缝，批处理无法在宿主侧安全读取商品结构与素材路径。
2. 需要将「套拍队列状态机」持久化到宿主磁盘，支持进程异常重启后的恢复，以及部分失败重试与中途取消；同时遵循插件边界约束，`omnimux-assets` 前端仅通过 HTTP 接口驱动任务，严禁跨插件源码耦合。
3. 顺带修复合并后隔离 Dev 验收中发现的 R2a「将时间轴存为配方」弹窗 3 项前端细节（动画关键帧 `transform: scale` 覆盖居中变换致 `400px` 窄屏右溢、`DialogHeader` 纵向堆叠关闭按钮、以及 `v1Editing.js` 覆盖词条键）。

R2b 的目标是交付端到端 **单配方多商品批量套拍队列**：
- `omnimux-products` 只读 Cordis 服务接缝 `productsLibrary`（`{ list, getView }`），冻结只读暴露面，绝不修改或移动原始磁盘文件路径。
- `omnimux-clip` 领域装配器与持久队列 `src/recipes/batch.js`（`buildProjectFromRecipeAndProduct` 与 `createRecipeBatchService`）：严格入库商品真实图片/视频到内容寻址 `clip-vault`（纯文本/数字商品显式产出警告而不伪造链接），原子落盘 `recipe-batches.json`，支持崩溃恢复（遗留 `running` 条目置为 `failed` 并标记 `batch-interrupted`）、5 态追踪（`queued` / `running` / `done` / `failed` / `canceled`）、`create` / `list` / `get` / `cancel` / `retry`，并通过 HTTP `/omnimux-clip/api/recipe-batches*` 与 Agent 工具 `clip_recipe_batch` 同源提供。
- `omnimux-assets` 前端「批量套拍」入口与双步骤弹窗 `RecipeBatchModal.jsx`（网格卡片菜单、列表操作菜单及配方文本弹窗头部接入），纯 HTTP 调用与 `window.__omnimuxWorkbench.open` 跳转至 `omnimux-clip:studio`。

## 对标研究与取舍

1. **顺序持久队列 + 崩溃恢复 vs 内存并发循环**：
   - 采用顺序异步执行器并将每步状态原子写入 `<clipDataDir>/recipe-batches.json`，防止多路大文件同时写入造成磁盘与哈希峰值；启动加载时将遗留 `running` 状态项收敛为 `failed`（`batch-interrupted`），保证重试按钮可安全恢复未竟项。
2. **严格真源媒体入库 vs 占位符捏造**：
   - 仅当商品存在可读的真实栅格图片/视频路径时，通过临时副本经 `inspectStagedMedia` 与 `persistToClipVault` 写入内容寻址存储；对数字商品或无可用实拍图商品生成含字幕与分段脚本的占位空轨并明确记录 `warnings`，不发明虚拟 URL 或绕过校验。
3. **跨插件隔离口径**：
   - 宿主侧通过 Cordis `productsLibrary` 只读接缝通信；浏览器客户端遵循插件边界门禁，`omnimux-assets` 仅请求 `/omnimux/products/state`、`/omnimux-clip/api/recipes/:id` 与 `/omnimux-clip/api/recipe-batches*`，不引入任何 `omnimux-clip` 源码。

## 假设

1. 当 `omnimux-products` 暴露冻结只读的 `productsLibrary` 接缝、`omnimux-clip` 通过 `buildProjectFromRecipeAndProduct` 把真实商品图片/视频入库到 `clip-vault` 并按配方生成含音视频轨/转场/插值字幕/章节标记的原生工程，且 `createRecipeBatchService` 在每步原子落盘状态并在重启时把残留 `running` 收敛为 `failed`（`batch-interrupted`）时：HTTP `/recipe-batches*` 与工具 `clip_recipe_batch` 能稳定支撑局部失败重试、取消、崩溃恢复与「打开剪辑」。
2. 当 `clip-export-recipe-enter` 移除了 `transform` 覆盖、头部改用纯容器并避免词条重名键时：R2a 弹窗在桌面与 `400px` 窄屏均严格居中且零水平溢出，中文标签正确显示「配方名称」与「保存配方」。

## 证伪方式

1. 暂存（`git stash push`）本 PR 的 `omnimux-products`、`omnimux-clip`、`omnimux-assets` 新增/改动源码。
2. 运行新增测试 `plugins/plugins/omnimux-products/src/products-library-seam.test.js`、`plugins/plugins/omnimux-clip/src/recipes/batch.test.js`、`plugins/plugins/omnimux-assets/src/client/recipe-batch-modal.test.js`、`plugins/tests/integration/clip-recipe-batch.test.mjs` 与 `plugins/plugins/omnimux-clip/src/tools.test.js`：预期接缝暴露、媒体入库与无媒警告、5 态切换、崩溃恢复、取消与重试冲突以及 R2a 居中回归断言失败。
3. 恢复改动（`git stash pop`）后，全部单测、跨插件集成测试、构建与门禁全绿通过。

## 验收标准

1. **跨插件接缝与测试**：`omnimux-products` 暴露冻结只读的 `productsLibrary`（`{ list, getView }`），`products-library-seam.test.js` 全绿，且不修改/移动原始 `real_path`。
2. **核心批量队列与双端同源**：`batch.test.js` 与 `clip-recipe-batch.test.mjs` 覆盖多商品顺序创建、真图入库与无媒警告、缺失商品局部 `failed` 与 `retry`、`cancel` 将排队项置 `canceled`、`409 batch-conflict`、`503 products-library-unavailable`、崩溃重启将 `running` 恢复为 `failed`（`batch-interrupted`），以及 `POST /recipe-batches` 与 `clip_recipe_batch` 同源一致。
3. **前端接入与演示对齐**：先完成高保真 HTML 演示在独立浏览器下的双主题与 `400px` 窄屏评审；`RecipeBatchModal.jsx` 仅消费允许清单 `--dsw-*` Token 与 `dsh-ui-kit`，无静默 catch、无中点字符，完整接入卡片菜单、列表菜单与文本弹窗头部；R2a「存为配方」弹窗居中、`X` 按钮对齐与词条修复就绪。
4. **全门禁与 Dev 端到端**：全部构建、锁文件、工具套件、边界、Token、弹窗防透底、i18n 与旧标准声明门禁通过；隔离 Dev 同步后完成真实配方导出 -> 资产「批量套拍」选中多商品 -> 队列 `done` ->「打开剪辑」进入真实时间轴的全链路验证与资源清理。

## 旧标准变更

以下三个既有用例的期望随 Clip 注册工具从 14 个增至 15 个（新增 `clip_recipe_batch`）而更新，不是削弱。新增工具与队列行为（批量装配、`clip-vault` 入库、顺序队列状态机、取消与重试冲突、崩溃恢复、HTTP 与工具同源）由新增测试 `plugins/plugins/omnimux-clip/src/recipes/batch.test.js` 与 `plugins/tests/integration/clip-recipe-batch.test.mjs` 完整断言；旧断言写死 14 个工具名清单，新工具加入后必然失败，新期望仍校验完整名单且整个 `tools.test.js` 通过。

第四项既有 R2a 静态检查用例同期增强（未削弱）：为修复 R2a 弹窗三项问题（移除覆盖居中的 `scale(` 关键帧变换、以 `.clip-export-recipe-header` 取代 `<DialogHeader` 防止窄屏关闭按钮换行、并将与 `v1Editing` 冲突的词条键 `'Recipe name'` / `'Save recipe'` 迁移为 `'Replication recipe name'` / `'Save replication recipe'`），更新该用例内部断言继续校验完整接线与中文渲染 `'配方名称'` 与 `'保存配方'`。

- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers the thirteen tool names including clip_templates and recipe tools`
- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers tools, prompt and clipEditor seam`
- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers the thirteen Clip tools and forwards the Cordis execution identity`
- `plugins/plugins/omnimux-clip/src/recipes/extract.test.js` :: `wires ClipExportRecipeButton inside Toolbar right section and places UI outside openreel/ without silent catches or raw status hex classes`
