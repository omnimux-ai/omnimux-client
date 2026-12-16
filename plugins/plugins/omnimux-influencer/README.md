# omnimux-influencer

OmniMux 角色工作台插件（Beta）：在桌面端直接以按账号隔离的嵌入式容器承载云端唯一真源页面（`/influencer?embed=desktop`），并通过官方 Hub seam（`omnimuxInfluencer`）向 AI Agent 提供精确 10 个云端角色创作与资产协同工具。

## 核心架构与交付能力

- **UI Surface（云端嵌入式 `WebContentsView` + 浏览器降级）**：
  - 通过 `window.__omnimuxSidebar.registerExploreItem` 注册至左侧工作台导航与页签（`omnimux-influencer:workbench`）。
  - 在 Electron 桌面壳（`dsh-desktop-next`）中复用 `dshDesktop.omnimuxWeb` 挂载持久化账号隔离的 `WebContentsView`（`persist:omnimux-web-<hash>`），遵循 `everOpened` + `display: 'none'` 保活约定、模态弹窗自动遮挡隐藏、实时语言与任务失效事件同步，以及一键「保存到桌面资产」「添加到对话」。
  - 在非 Electron 浏览器运行态下提供清晰的「在浏览器中打开」降级入口。
- **Agent Tool Surface（10 个精确云端工具）**：
  - `influencer_get_overview`：查询云端模型选项、分类体系与视觉/动作风格配置。
  - `influencer_generate_character`：生成虚拟角色设定照（按角色维度自动幂等入 Vault 资产库）。
  - `influencer_generate_multiview`：为指定角色生成多视角三视图并追加归并至原角色资产。
  - `influencer_generate_styling`：基于角色参考图执行换装与定妆照生成并自动入库。
  - `influencer_plan_recreate`：调用云端复刻分析流水线生成结构化动作/同款草稿。
  - `influencer_inspect_video`：分析参考视频时长与分辨率等元信息。
  - `influencer_generate_motion`：生成动作迁移或物品替换视频（遵循策略绝不自动写入角色资产库）。
  - `influencer_upscale`：对图像或视频执行高清超分处理。
  - `influencer_list_tasks`：查询云端角色与视频创作历史及单个任务详情/产物。
  - `influencer_save_asset`：按 `taskId` 幂等同步或删库重建云端角色产物至桌面 Vault（`confirmPolicy: none`，无本地预设删除分支）。
- **HTTP Surface & 运行时安全边界**：
  - 注册 `/omnimux/influencer/*` Host 路由（`auth: 'required'`），写入端点启用 `requestRejection` 同源/CSRF 守卫、JSON 密钥脱敏与 `Content-Length` 双上限校验；
  - 媒体上传强制检查绝对路径、拒绝符号链接及祖先链接、拒绝敏感目录/凭据与文件头魔数嗅探；公网产物下载复用 `omnimuxInfluencer` 的 DNS IP 固定与手动重定向保护；缓存目录（`$DSH_HOME/omnimux/influencer/cache/`）按魔数写盘并设 100 文件 / 256 MiB LRU 上限，读取响应统一附加 `nosniff`、`sandbox` CSP 与 `same-origin` CORP 头。
