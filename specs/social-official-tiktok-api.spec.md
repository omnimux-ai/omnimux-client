# Official TikTok API Channel (`official_api`) and Dual View Mode Specification

- Issue: `omnimux-ai/omnimux-client#1840`
- Scope: `plugins/plugins/omnimux/src/official/`, `plugins/plugins/omnimux-social/`, `plugins/docs/contracts/plugin-route-tool-parity.json`

## 假设

1. 桌面端 `omnimux-social` 可以通过扩展 Hub 插件 `omnimux` 的 Cordis 接缝 `omnimuxOfficialSocial` 复用现有官方账号与发布后端能力，无需在 `omnimux-social` 内持有 TikTok 令牌、密钥或直接请求网关，也无需新增重复的 Agent 工具。
2. 将官方 API 账号表示为第三种 `runtimeKind: 'official_api'` 后，可以在 `accounts/store.js`、`engine/consistency.js`、`risk/controller.js`、`publish/orchestrator.js` 和 `publish/submit-execution.js` 中显式分流，使官方通道完全绕过 PiBrowse 环境、代理、一致性风险评分、养号冷启动锁和浏览器副作用，同时通过跨通道混发拦截确保发布语义清晰。
3. 在 `config-store.js` 增加 `localMatrixEnabled: null | boolean` 偏好，未显式设置时按本地是否已存在浏览器/设备账号、代理、已配对设备或自动化计划自动解析，可以保证存量矩阵用户零回退，同时让全新安装默认进入干净的 Official Clean Mode（隐藏 Auto Ops、Environment 和 PiBrowse 引导横幅）。
4. 沿用历史 `omnimux-publish` 的合规校验规则并结合定稿演示页的单账号折叠布局、可播放稳定 `<video>` 预览、无默认隐私选择、右侧不遮挡冲突提示和内联四步进度条，可以满足 TikTok Direct Post 审核的 Required UX Implementation 要求并让 1440x900 首屏完整呈现发布按钮。

## 证伪方式

1. 若 `omnimuxOfficialSocial` 在对应能力被 gate 关闭时仍发起网络请求，或 `putPresignedMedia` 丢失 `If-None-Match` 等预签名请求头，或向对象存储请求泄露 `Authorization`/`New-Api-User`，则接缝设计假设被证伪。
2. 若官方账号出现在一致性碰撞集群或风险统计中，或在 Official Clean Mode 下仍触发 PiBrowse sidecar 自动启动、安装横幅或 `statusNeedsSetup` 徽标，或混选 `official_api` 与 `browser`/`device` 账号时未被后端拒绝，则零污染与视图隔离假设被证伪。
3. 若单账号模式下 `Publish` 按钮掉出 `1440x900` 首屏、切换隐私/互动/商业披露开关导致 `<video>` 重新挂载闪烁、或 `Branded content` 与 `SELF_ONLY` 冲突提示遮挡下拉菜单项，则界面合规与可用性假设被证伪。
4. 可执行验证命令：
   - `corepack pnpm --dir plugins run build:all`
   - `corepack pnpm --dir plugins --filter omnimux test`
   - `corepack pnpm --dir plugins --filter omnimux-social test`
   - `corepack pnpm --dir plugins run verify:tools`
   - `corepack pnpm --dir plugins run verify:stages && corepack pnpm --dir plugins run verify:dsw-tokens && corepack pnpm --dir plugins run guard:popover && corepack pnpm --dir plugins run verify:silent-catch && corepack pnpm --dir plugins run lint:i18n`
   - `node --test plugins/plugins/omnimux-social/src/client/official-tiktok-api.e2e.test.js`
   - `corepack pnpm prepush:check`

## 用户旅程与核心验收标准

### 1. 双模式视图隔离（Official Clean Mode vs Full Local Matrix Mode）
- 全新安装（无本地浏览器/设备账号、代理、已配对设备、自动化计划）自动解析为 `localMatrixEnabled: false`。
- Official Clean Mode：仅显示 `Publishing`、`Accounts`、`Analytics` 三个一级标签；隐藏 `Auto Ops` 与 `Environment`；隐藏 PiBrowse 安装进度、未启动横幅与未就绪徽标；`Accounts` 隐藏 `iOS Devices` 和 `Risk Guard` 子标签；`AddAccountModal` 仅呈现官方 TikTok OAuth 授权入口与轮询状态。
- 右上角设置齿轮打开工作区设置气泡（使用宿主 Popover/Menu 原语），提供可逆的 `Local Matrix Extensions` 开关。开启后恢复完整本地矩阵标签、环境设置与三通道添加入口；关闭后回到干净模式。

### 2. Hub 接缝与官方通道后端契约
- `omnimuxOfficialSocial` 接缝覆盖 `listAccounts`、`connectAccount`、`disconnectAccount`、`creatorInfo`、`presignMedia`（透传可选 `size_bytes`）、`putPresignedMedia`（原样透传全部预签名 `headers` 与 `upload_method`，绝不注入 OmniMux 令牌头）、`createPost`、`getPost`、`getSeats`、`setAccountMeta`（仅限 UI 业主调用）。
- Agent 工具 `omnimux_publish_create` 保持严格校验 `agent_usable !== false`；UI 业主通过 `omnimuxOfficialSocial.createPost(..., { caller: 'ui' })` 发布不受 `agent_usable` 限制，但仍校验 `provider` 与账号归属。
- `official_api` 账号镜像自远端 `tiktok_direct` 账号，使用 `official:tiktok_direct:<remoteId>` 唯一 ID；删除动作走远端断开授权，绝不触碰浏览器环境或设备租约。
- `POST /omnimux/social/publish/now` 拒绝混合 `official_api` 与 `browser`/`device` 账号；对纯官方发布任务直接运行四步流水线（上传媒体 -> 创建帖子 -> 轮询处理状态 -> 终态落账与进度推送）。

### 3. TikTok Official Composer 合规与可用性要求
- 无账号时展示居中 Onboarding 空状态：品牌标识、人类可读能力标签（`Direct Post` / `Inbox Draft` / `Basic Profile`，主卡片不展示原始 scope 字符串）、归属说明 `Official integration via omnimux.ai, operated by Twinspace Labs LLC`、主操作 `Connect TikTok`。
- 仅有一个可见账号时自动折叠左侧账号栏，展示紧凑单行账号与实时 Creator Info 状态条。
- 媒体模式字段对齐：
  - 视频模式：单个 `Caption` 文本框（上限 2200 字带计数），隐藏独立标题、标签栏与浏览器高级设置。
  - 图文模式：`Title`（上限 90 字）+ `Description`（上限 4000 字）+ 封面图索引选择（`photo_cover_index`），隐藏 `Duet` 与 `Stitch`。
- 实时拉取 `creator_info`：展示昵称、`@handle`、最大时长、手动刷新按钮；遇到禁止发布、频控、超长视频或令牌过期（含一键 `Reconnect TikTok`）时明确报错并拦截提交。
- 隐私范围下拉默认空值（不预选）；选项严格取自 `privacy_level_options`；勾选 `Branded content` 时禁用 `Only me` 并在下拉右侧不遮挡位置提示 `"Branded content visibility cannot be set to private."`。
- 互动开关（`Comment`、`Duet`、`Stitch`）默认全部不勾选；若创作者在 TikTok 端禁用则置灰禁用。
- 商业内容披露开关默认关闭；开启后显示独立 `Your brand` 与 `Branded content` 复选框；仅勾选前者提示 `Promotional content`，勾选后者提示 `Paid partnership`；开启但两者皆未选时禁用发布按钮并在悬停时提示 `"You need to indicate if your content promotes yourself, a third party, or both."`；选择 `SELF_ONLY` 时反向禁用 `Branded content`。
- AI 生成内容（`is_aigc`）独立开关默认关闭；若素材来自 OmniMux AI 资产库则展示非强制提示。
- 动态协议声明：默认与仅 `Your brand` 时展示 Music Usage Confirmation 链接声明；勾选 `Branded content` 后切换为包含 Branded Content Policy 与 Music Usage Confirmation 双链接声明。
- 草稿权限降级：账号无 `publish_direct` 时切换为 `Upload Draft` 流程并提示上传至 TikTok Inbox Drafts。
- 右侧手机预览使用稳定 `key` 的可播放 `<video controls playsInline>`，表单切换不重建视频节点，控制条与叠加文字互不遮挡。
- 内联四步进度条（`Upload` -> `Submit` -> `Processing` -> `Published` / `Draft Sent`）与活动中心及发布记录同步；处理中提示 `"It may take a few minutes to process and appear on your profile."`。

## 旧标准变更

- `plugins/plugins/omnimux-social/src/dispatcher-modules.test.js` :: `exports createSocialDispatcher only and preserves all 43 facade keys`
  - 原断言：校验 `createSocialDispatcher` 门面仅暴露原有 43 个键名。
  - 变更理由：本次新增官方 TikTok API 通道与双模式开关，门面新增 4 个方法（`getOfficialCreatorInfo`、`refreshOfficialAccounts`、`startOfficialConnect`、`updateWorkspaceSettings`），原有 43 个键名全部保留且零删除。
  - 新期望证据：用例更名为 `exports createSocialDispatcher only and preserves all 47 facade keys`，断言完整 47 个排序键名且 `omnimux-social` 全量测试 477/477 通过。
- `plugins/plugins/omnimux/src/official/social-seams.test.js` :: `mountOfficial provides all 9 seams, preserves all 42 tool names, and enforces capability gates on seams`
  - 原断言：校验 `mountOfficial` 提供的 Cordis 接缝列表为原有 9 项。
  - 变更理由：新增能力受控接缝 `omnimuxOfficialSocial` 供桌面端 `omnimux-social` 安全复用 Hub 官方账号与发布能力，原有 9 个接缝与 42 个工具名全部保留且零删除。
  - 新期望证据：断言接缝列表包含全部 10 项，并新增独立测试验证签名头透传、凭据隔离与 UI/Agent 权限边界，`social-seams.test.js` 3/3 通过。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `registers all 56 tools and every provided seam by default`
  - 原断言：校验 `apply()` 默认提供的接缝列表不包含 `omnimuxOfficialSocial`。
  - 变更理由：新增能力受控接缝 `omnimuxOfficialSocial` 供桌面端 `omnimux-social` 复用官方账号与发布后端能力，原有全部接缝与 59 个工具保持不变且零删除。
  - 新期望证据：在 `omnimuxAccounts` 之后纳入 `omnimuxOfficialSocial`，`apply.test.js` 全量通过。
- `plugins/plugins/omnimux/src/host/apply.test.js` :: `fine-grained disables media, text models, and official tools via gate`
  - 原断言：校验细粒度 gate 关闭部分能力后的接缝列表不包含 `omnimuxOfficialSocial`。
  - 变更理由：该用例保持 `omnimux_accounts_list` 开启，因此受其门控的 `omnimuxOfficialSocial` 接缝按契约同步暴露，其余被关闭能力仍被隐藏。
  - 新期望证据：在 `omnimuxAccounts` 之后纳入 `omnimuxOfficialSocial`，`apply.test.js` 全量通过。
