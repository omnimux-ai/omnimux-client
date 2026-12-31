# 桌面端直连参考图地址规范化与受管媒体解析接线

关联 Issue：[#1729](https://github.com/omnimux-ai/omnimux-client/issues/1729)

## 假设

桌面端（`dsh-app://app`）媒体视图带本地参考图直连生成失败的根因是三处叠加断链：`serializeReferenceAssets` 给受管相对路径误拼 `window.location.origin`，宿主 `mountHostInjectedRoutes` 早于 `createMediaResolver()` 执行且未向直连路由注入限定 `hub-generation` 作用域的 `mediaResolver`，以及存量持久化失败卡片保留了带协议前缀的旧地址。假设在不改动底层 `source-loader.js`、`gateway-upload.js`、`managed-media-provider.js` 与 `media-resolver.js` 的前提下，仅收口前端相对路径序列化、直连路由最小作用域解析接线与入口遗留前缀剥离，即可恢复桌面端新提交、存量失败卡重试与成品图二创，同时不扩大跨插件文件读取面。

## 证伪方式

在模拟桌面窗口 `dsh-app://app` 与本机回环源下执行三层验证：若 `serializeReferenceAssets` 或 `materializeAssetFile` 仍输出 `dsh-app://app` 或回环端口，或未通过 `isAllowedReferenceUrl` 白名单负向校验；若真实 `mountHostInjectedRoutes` 接收两张持久化参考图仍报路径非绝对或重复上传，或放行目录穿越、软链逃逸、`@asset/...`、`rival:...` 及其他插件作用域；若存量失败卡经 `createMediaViewerStore` 恢复或 `runGenerationTask` 重试仍向直连路由发送非相对路径，则当前方案被证伪。

## 开源对标与方案决策

- 决策级别：L2-Light
- 决策类型：security
- 决策边界：修复桌面端直连生图参考图地址断链，保持核心媒体层零桌面外壳协议耦合，并确保直连 HTTP 路由仅可解析 `hub-generation` 单一受管作用域。

### 对标 1：本仓既有受管媒体解析器与目录提供方

- 来源：仓内既有 `plugins/plugins/omnimux/src/host/media-resolver.js` 与 `plugins/packages/host-kit/src/managed-media-provider.js`
- 固定版本：`50d4ef54dccfe0f11038ef5c8f64e41a064e984c`
- 证据引用：`plugins/plugins/omnimux/src/host/media-resolver.js:244`（`createMediaResolver`）、`plugins/plugins/omnimux/src/host/apply.js:400`（`hub-generation` provider 注册）及 `plugins/packages/host-kit/src/managed-media-provider.js:588`（`resolvePath`）
- 证据等级：source-read
- 借鉴点：直接复用已有 `createManagedMediaDirProvider` 的目录围栏、祖先与叶节点非软链校验、`O_NOFOLLOW`、魔数白名单和 SHA-256 完整性校验，再以 `createScopedDirectMediaResolver` 限制直连 HTTP 路由仅允许 `hub-generation` 作用域且不透传未核验的 HTTP `sessionId`。
- 不采用及原因：不向直连路由直接暴露全量 12 个作用域的 `mediaResolver`，因为直连 HTTP 请求体缺少服务端会话归属核验，全量暴露会扩大跨插件文件读取面。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：保持前端拼接，在后端多处逐一兼容桌面协议） | 改动表面看起来较小 | 把桌面外壳 `dsh-app://` 耦合渗入 `source-loader.js`、`gateway-upload.js` 等核心模块；未来新增终端协议时多处校验易漂移 | 切换新协议或端口变更时，旧地址与多处判断再次分裂；`row.url` 未同步仍会重复上传 | 放弃 |
| 方案 B（推荐：前端保持规范相对路径，直连路由按 `hub-generation` 最小作用域接线，仅在存量恢复与 HTTP 入口剥离遗留前缀） | 核心后端零桌面协议耦合；同时修复视频首尾帧、已落盘成品图二创重复转码及旧失败卡重试 | 需在 `apply.js` 调整 `mediaResolver` 初始化顺序并在前端与入口补齐严格白名单归一化 | 非 `hub-generation` 作用域或非白名单 `dsh-app://` 路径会被 fail-closed 拒绝，符合最小权限预期 | 采用 |

### 证伪条件与最小验证

- 推翻条件：出现任一现有消费者强制要求 `serializeReferenceAssets` 输出 `window.location.origin` 绝对地址，或 `createScopedDirectMediaResolver` 无法拦截非 `hub-generation` 作用域引用。
- 最小实验：运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/desktop-reference-origin.test.js plugins/plugins/omnimux/src/media/direct-http-media-resolver.test.js plugins/tests/integration/cross-plugin-media-matrix.test.mjs`，并验证逐缺陷撤回时业务断言失败、恢复后全绿。
- 原创与许可证声明：全部实现为本仓原创改动，未复制第三方代码或外部资产。

## 回归验证

### 桌面端参考图序列化不拼接窗口协议前缀与存量失败卡重试自愈

- 输入范围：在 `window.location.origin` 为 `dsh-app://app` 或 `http://127.0.0.1:45120` 时，传入 `/omnimux/api/media/file?`、`/omnimux-workflow/api/local-file?`、`/omnimux-viewer/asset?` 等站内受管相对地址、遗留带协议前缀的持久化失败卡片及非白名单 `dsh-app://app/other.png` / 私网 HTTPS 地址。
- 性质：`serializeReferenceAssets` 与 `materializeAssetFile` 始终输出规范相对路径且不触发二次拉取；存量失败卡经 `createMediaViewerStore` 恢复或 `runGenerationTask` 内存重试均发送规范相对路径；`isAllowedReferenceUrl` 对非白名单协议与私网地址保持拒绝。
- 属性用例：`plugins/plugins/omnimux-viewer/src/media-viewer/desktop-reference-origin.test.js`
- 撤回后失败：内存暂存并撤回 `media-slot.js` 中移除 `window.location.origin` 拼接的修复后运行 `node --test plugins/plugins/omnimux-viewer/src/media-viewer/desktop-reference-origin.test.js`，退出码 1，报 `AssertionError [ERR_ASSERTION]: Expected values to be strictly deep-equal`。
- 恢复后通过：恢复同一文件后重跑同一命令，退出码 0，3/3 用例通过。

### 直连生图路由最小作用域接入受管媒体解析器与单入口解析

- 输入范围：经真实 `POST /omnimux/api/media/references` 写入 PNG/JPEG 两张参考图，再通过真实 `mountHostInjectedRoutes` 注册的 `POST /omnimux/api/media/generate` 发送规范相对路径与遗留 `dsh-app://app` / 回环前缀路径，同时注入目录穿越、软链逃逸、`@asset/foo`、`rival:abc`、`social-media` 作用域引用及缺失 `mediaResolver` 样本。
- 性质：合法参考图经 `createScopedDirectMediaResolver` 还原并同步 `row.url` 与 `row.pathOrUrl`，通过字节探针且每张图仅上传网关一次；所有非法路径、越权作用域及缺失解析器请求一律 fail-closed 返回 400 或抛错且不泄露宿主机根目录。
- 属性用例：`plugins/plugins/omnimux/src/media/direct-http-media-resolver.test.js`
- 撤回后失败：内存暂存并移除 `http-wiring.js` 向直连路由注入的 `mediaResolver: directMediaResolver` 后运行 `node --test plugins/plugins/omnimux/src/media/direct-http-media-resolver.test.js`，退出码 1，断言 `400 !== 200`，响应为 `{"ok":false,"error":"media reference requires mediaResolver: /omnimux/api/media/file?name=refs%2Fef695dbf9256be3005a50e44acda4056950d4d8849aee979cd4b984438957ced.png","code":"omnimux-invalid-request"}`。
- 恢复后通过：恢复同一文件后重跑同一命令，退出码 0，2/2 用例通过。

### 桌面窗口协议到真实宿主直连路由跨插件端到端闭环

- 输入范围：在模拟桌面 `dsh-app://app` 环境下，通过 `omnimux-viewer` 的 `submitDirectMediaGeneration` 提交双图参考任务，以及从 `localStorage` 恢复遗留 `dsh-app://app` 失败卡片并经 `runGenerationTask` 重试，直连桥接真实 `mountHostInjectedRoutes` 与 `hub-generation` provider。
- 性质：新提交与存量重试两条跨插件链路均输出规范相对 `/omnimux/api/media/file?name=refs%2F...` 引用，通过字节探针与单次网关上传并进入 `completed` 状态。
- 属性用例：`plugins/tests/integration/cross-plugin-media-matrix.test.mjs`
- 撤回后失败：内存暂存并同时撤回 `media-slot.js` 去前缀修复与 `http-wiring.js` `mediaResolver` 注入后运行 `node --test plugins/tests/integration/cross-plugin-media-matrix.test.mjs`，退出码 1，断言 `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal: 0 !== 1`（生成完成数预期 1 实际 0）。
- 恢复后通过：恢复两文件后重跑同一命令，退出码 0，4/4 用例通过。
