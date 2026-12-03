# 角色工作台自动入库至资产库角色分类

- **关联 Issue**：#603
- **影响范围**：`plugins/plugins/omnimux-influencer`

## 背景与目标

1. 在 `omnimux-influencer` 完成角色定妆照（文生图与图生参考图）及 16:9 多视图四宫格派生后，自动同步写入 `omnimux-assets` 的 `character`（角色）分类，无需用户每次手动点击「保存到资产库」。
2. 保证同名防重、来源幂等查重（`influencer:<taskId>`）、并发队列串行锁与多视角文件增量追加（保留角色定妆照作为封面）。
3. 将自动入库与主生成解耦隔离：`assetLibrary` 不可用或写入报错时，不影响角色生成任务的 `SUCCESS` 终态与本地产物可用性，并保留手动 `saveToAssetLibrary` / `influencer_save_asset` 的幂等兜底。
4. 修复参考图列表与路径解析中对 `omnimux-assets` 真实预览路径（`/omnimux/assets/library/preview?id=...&file=...`）的支持，实现「生成自动入库 -> 资产库角色页展示 -> 角色工作台选取复用（零外网下载）」端到端闭环。

## 契约与核心设计

- **数据层**：`createTask` 记录新增 `assetId` 字段，自动或手动入库后持久化更新任务记录并刷新 `influencer:task-updated` 事件。
- **同步模块 `src/asset-sync.js`**：
  - 按 `taskId`（若为 `multiview` 则归属 `parent_task_id` 根角色任务）加串行互斥锁，消除根图与派生并发竞态。
  - 命名优先级为显式名称 -> `brief` 摘要 -> 按 `taxonomy.json` 与中文本地化词表拼接特征短名（人类限 3 个核心特征，宠物带 `猫咪角色` / `狗狗角色` 前缀），超长安全截断至 40 字符并在 `name-conflict` 时自动尝试 `(2)` 到 `(20)` 及任务尾码后缀。
  - 查重优先 `getAsset(rootTask.assetId)`，次选 `findBySource('influencer:<rootTaskId>', { requireFiles: true })`；已存在且缺少多视角文件时调用 `attachFiles` 增量追加而不覆盖封面。
- **客户端与契约同步**：`InfluencerStage` 订阅 `omnimux:assets:changed` 并在定妆照、多视角、手动入库后刷新概览列表；不额外弹冗余 Toast，保持 `Show, Don't Tell`。
