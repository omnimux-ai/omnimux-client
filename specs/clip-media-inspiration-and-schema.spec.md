# 统一受管媒体解析（灵感库与资产库）并补齐 `clip_look_media` 参数范围说明与报错

关联工单：#1395

## 假设

1. **`clip_look_media` 参数越界报错根因**：`plugins/plugins/omnimux-clip/src/tools-schema.js` 的 `toHarnessParameters()` 移除了 `minimum`/`maximum`/`exclusiveMinimum`/长度等 JSON Schema 约束关键字，且 `clip_look_media` 未在参数 `description` 中标明合法区间；同时 `validateValue()` 统一抛出笼统的 `<field> has an invalid value.`，模型在事前看不到 `count` 上限为 12、事后也看不到具体合法范围。
2. **跨插件媒体访问口径分裂根因**：Hub `mediaResolver` 仅有 `project-asset`、`library-file`、`clip-vault`、`canvas-node` 四种 scope，缺少 `inspiration-media`；`omnimux-clip` 未接入 `inspirationLibrary` 服务，也不识别 `@inspiration/...`、`@asset/...` 或已登记的受管灵感/资产路径；同时 `omnimux-video` 的 `materializeInput()` 未处理 `@inspiration/...` 与 `@asset/...` 虚拟引用，与 `inspiration_create` 的工具说明不一致。

## 证伪方式

- 若 `toHarnessParameters()` 发布的 `clip_look_media` 参数说明缺失 `1-12`、`1-4`、`160-640` 或选择器提示，或传入 `count: 28` 时未在 `invalid-json` 报错文本中明确给出 `1`、`12` 与 `28`，说明缺陷 1 未修复。
- 若在真实 `createMediaResolver()` 装配下，`clip_look_media`、`clip_note_media`、`clip_analyze(media_index)` 或 `clip_edit(import_media)` 拒绝 `inspirationId`、`@inspiration/<id>`、已登记灵感文件、`@asset/<id>` 或已登记资产文件，或者允许任意工作区外未登记路径与逃逸符号链接通过校验，说明缺陷 2 未修复或破坏了安全边界。
- 若 `omnimux-video` 的 `materializeInput()` 无法解析 `@inspiration/...`、`@asset/...` 或放行未知 `@...` 引用，说明视频处理工具未对齐。
- 可执行验证命令：`corepack pnpm --dir plugins --filter omnimux test`、`corepack pnpm --dir plugins --filter omnimux-inspiration test`、`corepack pnpm --dir plugins --filter omnimux-assets test`、`corepack pnpm --dir plugins --filter omnimux-video test`、`corepack pnpm --dir plugins --filter omnimux-clip test`。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在不放宽会话工作区对任意宿主机本地路径和符号链接拦截的前提下，通过 Hub `mediaResolver` 新增 `inspiration-media` scope 并为 `inspirationLibrary`/`assetLibrary` 暴露 `resolveManagedMedia`，统一 `omnimux-clip`、`omnimux-inspiration`、`omnimux-assets` 与 `omnimux-video` 的受管媒体读取契约，同时在不改变 `invalid-json` 错误码的前提下补齐 `clip_look_media` 参数说明与越界区间诊断文案。

### 对标 1：omnimux-assets `library-file` 媒体提供方

- 来源：plugins/plugins/omnimux-assets/src/media-provider.js
- 固定版本：b70bc5d7d
- 证据引用：plugins/plugins/omnimux-assets/src/media-provider.js:153-241
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有模块，原创实现未复制第三方代码）
- 借鉴点：沿用 `O_RDONLY | O_NOFOLLOW` 打开文件、首块 512 字节 SVG 嗅探拒收、256 KiB 分块 SHA-256 与 `(dev, ino, size, mtimeNs)` 一致性复核，以及返回不含宿主机绝对路径的 `canonicalHandle`。
- 不采用及原因：不把灵感媒体搬迁进资产库存储目录，继续保留 `omnimux-inspiration` 对 `$DSH_HOME/omnimux/inspirations/media/` 的独立存储所有权与清理语义。
- 反面样本或已知限制：存量调用方必须显式传入 `libraryAssetId` 才能走 `library-file`；模型仅拿到虚拟引用或已登记文件路径时仍会被 `omnimux-clip` 拦截，因此本次补齐 `resolveManagedMedia` 升级路径。

### 对标 2：omnimux-workflow `project-asset` 与 `canvas-node` 提供方

- 来源：plugins/plugins/omnimux-workflow/src/workflow/media/workflowMediaProviders.ts
- 固定版本：b70bc5d7d
- 证据引用：plugins/plugins/omnimux-workflow/src/workflow/media/workflowMediaProviders.ts:31-600
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有模块，原创实现未复制第三方代码）
- 借鉴点：由领域插件自行持有存储与校验逻辑，并通过 `ctx.effect` 向中立 Hub `mediaResolver` 注册 scope 提供方，保持 `omnimux-clip` 与上游领域存储解耦。
- 不采用及原因：灵感库条目属于跨会话可复用的库资源，不绑定画布 `workspaceId`，因此不照搬画布工作区绑定 ACL，而以受管目录段级 `lstatSync` 防软链与存储登记核验为准。
- 反面样本或已知限制：无画布绑定时无法引用画布节点资源，若未给灵感库提供独立 scope 则在独立剪辑与复刻链路无法访问。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅在带入对话时复制进会话目录，保持剪辑沙箱不变） | 改动面小，不扩展 `MEDIA_HANDLE_SCOPES` | 无法解决已入库灵感/资产的虚拟引用、`inspirationId` 与既有已登记路径在 `clip_look_media`/`clip_edit`/`video_process` 间的割裂，也会复制大视频占用磁盘 | 用户或技能直接传 `@inspiration/<id>`、`@asset/<id>` 或 `inspiration_get` 返回的受管路径时仍然报错 `path-denied` | 放弃 |
| 方案 B（推荐方案：`mediaResolver` 新增 `inspiration-media` + 虚拟/受管路径升级 + 工具参数说明与边界报错） | 从根因统一四个插件的受管媒体读取契约，不放宽任意宿主机路径访问，同时让模型事前知晓参数上下限、事后获得可行动报错 | 涉及跨插件契约、注册表清单与 `docs/contracts/` 文档同步，需要补齐完整双向安全与集成测试 | 未登记的任意外部路径与指向目录外的符号链接仍必须返回 `path-denied`；HTTP 接口仍拒绝原始 `path`/`sourceUrl` | 采用 |

### 证伪条件与最小验证

- 推翻条件：若新增 `inspiration-media` 后 `verify:plugin-load` / `test:agent-tools` 暴露宿主级 scope 白名单冲突，或 `rival-accounts-store` 无安全只读查询接口且引入明显同步 I/O 阻塞，或任意工作区外未登记文件能绕过 `path-denied` 被读取，则需回退并重新评估 scope 范围。
- 最小实验：在真实 `createMediaResolver()` 中装配 `createInspirationMediaProvider` 与 `createLibraryMediaProvider`，验证 `clip_look_media` 对 `inspirationId`、`@inspiration/<id>.mp4`、已登记灵感文件、`@asset/<id>`、已登记资产文件返回 contact sheet，同时验证未登记外部文件与逃逸符号链接仍抛出 `path-denied`。
- 原创与许可证声明：全部新增与修改代码为本仓原创实现，遵循 AGPL-3.0，未复制第三方代码或资产。

## 回归验证

### clip_look_media 参数上下限对模型可见性与越界报错区间

- 输入范围：`clip_look_media` 发布的工具参数定义，以及 `count`（1–12）、`columns`（1–4）、`tileWidth`（160–640）的合法与越界整数（`count: 28`、`columns: 5`、`tileWidth: 100`）。
- 性质：发布 schema 的参数说明显式给出区间与选择器口径，`validateValue` 越界保持 `code: 'invalid-json'` 且报错正文包含上下限与实收值。
- 属性用例：`plugins/plugins/omnimux-clip/src/tools-modules.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux-clip/src/tools-schema.js` 与 `plugins/plugins/omnimux-clip/src/tools.js` 修改并运行 `node --test --test-name-pattern="publishes clip_look_media bounds" plugins/plugins/omnimux-clip/src/tools-modules.test.js`，断言 `props.count.description` 匹配 `/1-12/` 失败（`ERR_ASSERTION: Received type undefined`）。
- 恢复后通过：恢复上述两处修改后以同一命令复跑，1/1 通过，退出码为 0。

### 灵感库与资产库受管媒体在 Clip 与 Video 工具间统一读取且维持工作区沙箱

- 输入范围：会话工作区内文件、`inspirationId` / `mediaKey`、`@inspiration/<id>`、`@asset/<id>`、已登记的灵感库与资产库受管文件路径，以及工作区外未登记文件、逃逸符号链接、未知虚拟前缀与 HTTP 原始 `path` 请求。
- 性质：受管来源通过 Hub `mediaResolver`（含新增 `inspiration-media` scope）在 `clip_look_media`、`clip_note_media`、`clip_analyze(media_index)`、`clip_edit(import_media)` 与 HTTP `/media/contact-sheet` 均能解析读取；任意工作区外未登记路径与符号链接逃逸维持 `path-denied` 且不泄露工作目录；HTTP 接口继续拒绝原始 `path`/`sourceUrl`。
- 属性用例：`plugins/plugins/omnimux-clip/src/tools.test.js`
- 撤回后失败：仅撤回 `plugins/plugins/omnimux-clip/src/media/authorizeToolMedia.js` 修改并运行 `node --test --test-name-pattern="clip media tools accept inspirationId" plugins/plugins/omnimux-clip/src/tools.test.js`，`clip_look_media({ inspirationId: 'insp_1', count: 2 })` 抛出 `ClipDomainError [invalid-json]: media requires exactly one of path/sourceUrl, libraryAssetId, canvasNodeId, projectAssetId, or motionClipId.`。
- 恢复后通过：恢复修改后以同一命令复跑，1/1 通过，退出码为 0。

兄弟路径同步覆盖：`video_process` `materializeInput`（`plugins/plugins/omnimux-video/src/understand/virtual-reference.test.js`）、`inspiration-media` 提供方与 `@inspiration/...` / 对标帖解析（`plugins/plugins/omnimux-inspiration/src/media-provider.test.js`）、`assetLibrary.resolveManagedMedia`（`plugins/plugins/omnimux-assets/src/media-provider.test.js`）以及 Hub `mediaResolver` 句柄校验（`plugins/plugins/omnimux/src/host/media-resolver.test.js`）。
