# 右侧文件预览全格式补齐、音视频流式播放与安全原地编辑

- 关联工单：#1534
- 基线：`origin/main`（`b28002c31`）
- 影响范围：`plugins/plugins/omnimux-viewer/`

## 假设

1. DSH `0.4.0-rc.1` 在客户端暴露官方 `ctx.documentPreviews` 注册表与 `sidebar.right.tab.document` / `.action` / `.actions` / `.unpreviewable` 槽位（无隔离作用域），且允许动态扩展插件按 `loading: 'renderer'` 模式接管二进制文件，从而绕过 `workspaceFiles.readBytes` 的 32 MiB 整文件读取上限与纯文本回退。
2. 在 Host 侧，Electron Node `24.22.3` 已原生内置 `node:sqlite`（`DatabaseSync`，已在 PR #1533 打包产物中实测可用），`omnimux-viewer` 已有带 HMAC 签名、防符号链接 `O_NOFOLLOW` 和 HTTP Range 流式响应的 `/omnimux-viewer/asset` 路由；复用该路由配合零新增 npm 依赖的纯 TypeScript 解析器（PSD、RTF、ZIP/TAR/GZ）与可选 `officeKit` / `sharp` / 系统 `sips` 探测，即可覆盖全部目标格式。
3. 将 `omnimux-viewer/sidebar-editor` 以 `builtin` 优先级在 DSH 内置渲染器之后注册（且 `SIDEBAR_SWITCHER_EDITOR_EXTS` 仅包含 DSH 已有按扩展名匹配的只读渲染器格式，排除 `.txt`/`.text` 等未匹配后缀以免抢占 DSH 分页 `TextBody`），同时在 `sidebar.right.tab.document.actions`（通过 `inject: (sessionId) => ({ sessionId })` 注入当前标签会话 ID）提供「编辑」快捷入口，即可保证 Markdown / Code / HTML / CSV / Text / Image / PDF / Office 始终保留 DSH 内置只读渲染为默认，而用户可随时一键进入带乐观锁版本冲突保护（`409`）与原子写入的原地编辑器。

## 证伪方式

1. 若 `omnimux-viewer` 动态客户端包在 Playwright 真实浏览器 E2E 中无法向 `documentPreviews` 或 `sidebar.right.tab.document*` 注册，或导致 DSH 内置 Markdown / Code / CSV 查看器被抢占默认位置，则假设 1/3 不成立。
2. 若在安全集成测中出现未鉴权放行、缺失 `connection` 未返回 `503`、`cross-site`/`same-site` POST 未返回 `403`、超限请求体未返回 `413`、软链目标/祖先逃逸、敏感文件可读/可写、工作区根外可写、SQLite 表名注入或并发覆盖未触发 `409`，则安全性假设不成立。
3. 若视频 `.mp4` 无法通过 HTTP `206` Range 解码首帧与拖动进度条，或 `.wav` / `.psd` / `.zip`（含 `../evil` 路径穿越标记） / `.sqlite` / 字体瀑布流 / CSV 表格编辑写回在真实浏览器下任一失败，则功能假设不成立。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：architecture
- 决策边界：在 `plugins/plugins/omnimux-viewer/` 内零新增 npm 运行时依赖补齐右侧文件预览全格式（流式音视频、扩展图片、OpenDocument/RTF、只读压缩包目录、只读 SQLite、字体样例）、安全原地编辑（文本/代码/Markdown/JSON/YAML/HTML/CSV/TSV）及不可预览二进制分类说明；不修改只读 `app/deepseek-harness/` 子模块，不破坏 `display_file` 既有契约。

### 对标 1：deepseek-harness 文档预览槽位与授权边界

- 来源：`deepseek-ai/deepseek-harness`（本仓子模块 `app/deepseek-harness`）
- 固定版本：`0.4.0-rc.1`
- 证据引用：`app/deepseek-harness/packages/client/ui-sidebar-documentpreview/src/client/document/contract.ts`、`app/deepseek-harness/packages/client/ui-sidebar-documentpreview/src/client/document/registry.ts`、`app/deepseek-harness/packages/api/workspace-files/src/index.ts:240`
- 证据等级：source-read
- 许可证核验：MIT
- 借鉴点：采用 `loading: 'renderer'` 模式避免大视频触发整文件内存读取；通过 `ctx.get('workspaceFiles')?.scopeOf(sessionId)` 复用宿主权威会话根目录与权限边界；把 `.action` / `.actions` / `.unpreviewable` 槽位与内置只读预览器解耦。
- 不采用及原因：不把 `documentPreviews` 写入插件顶层 `export const inject`，以免无侧栏或无文档预览的 headless/旧宿主启动失败；采用可选嵌套 `ctx.inject(['documentPreviews', 'slots'], ...)`。
- 反面样本或已知限制：`workspaceFiles` 本身严格只读，不提供写入 RPC；因此编辑保存由插件自建带工作区根校验、同源 CSRF 守卫与乐观锁的专用路由。

### 对标 2：microsoft/vscode 自定义编辑器与乐观并发写回

- 来源：`microsoft/vscode`
- 固定版本：设计模式参考（2026-12 核查，未复制源码）
- 证据引用：VS Code File Working Copy / Custom Editor 乐观并发模型（保存时校验文件修改时间戳与摘要，冲突提示用户选择保留/加载最新/覆盖）及 `plugins/plugins/omnimux-viewer/src/asset-route.ts` 既有 HMAC Range 通道
- 证据等级：official-doc
- 许可证核验：MIT（仅借鉴交互语义，全部原创实现）
- 借鉴点：读取返回内容哈希与版本，保存携带 `expectedHash` 并在外部改动后返回 `409 Conflict` 与最新内容供用户显式决策；写入先写同目录临时文件再原子重命名；压缩包严格只读列出目录、绝不解压落盘，并显式标记路径穿越条目。
- 不采用及原因：不引入 VS Code 完整 LSP / 多标签脏状态总线，避免超出侧栏轻量改稿范围；编辑保存聚焦单文件快速修改与表格行内编辑。
- 反面样本或已知限制：未引入大型第三方 Office 在线编辑库，Office 与音视频继续提供一键交接外部应用或全屏批注/剪辑工作台。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅在右侧放开 `mp4`/`mp3` 播放） | 改动面最小，风险最低 | 扩展图片、压缩包、SQLite、字体、ODT/RTF 与文本/Markdown/CSV 原地编辑仍全部缺失 | 业务团队日常打开 PSD、ZIP、数据库、字体和快速改文案/CSV 仍需频繁跳出应用 | 放弃 |
| 方案 B（零新增依赖：复用 HMAC Range 路由 + Node 24 内置能力 + 纯 TS 解析器 + DSH 公开槽位） | 零供应链膨胀与许可证风险；完整覆盖音视频、扩展图片、OpenDocument/RTF、ZIP/TAR/GZ、SQLite、字体与安全原地编辑；保留 DSH 内置只读首选 | PSD 仅覆盖合成位图 RGB/Grayscale（CMYK 回退系统 `sips`）；`7z`/`rar`/`zst` 依赖系统工具列目录；无 LibreOffice 时 RTF 仅提取结构化文本 | 遇到无系统解码器的平台处理特殊 HEIC/CMYK PSD 时明确提示 `decoder-unavailable` 与外部打开入口 | 采用 |
| 方案 C（引入 `sql.js`、`ag-psd`、`jszip`、`monaco-editor` 等多枚外部包） | 语法功能更全 | 明显增大插件单文件产物、引入额外依赖审计/许可证与锁文件改动 | 违反轻量动态插件约束，且冷启动变慢 | 放弃 |

### 证伪条件与最小验证

- 推翻条件：任一新增安全边界单测失败、Playwright 双主题/380px E2E 任意格式渲染或冲突恢复失败、或 `omnimux-viewer` 抢占 DSH 内置只读查看器默认优先级。
- 最小实验：先在仓外交付可交互 HTML 演示完成双主题与窄屏目视确认，再在工作树落地服务端与前端，执行单元/安全测试、Playwright 真实浏览器 E2E 及全部仓库门禁。
- 原创与许可证声明：全部新增代码原创实现，零新增 npm 运行时依赖，未复制任何 GPL/AGPL 或第三方代码；既有依赖与许可证清单保持不变。

## 安全不变量

1. 所有新增 5 条 HTTP 路由显式声明 `auth: 'required'`，复用 `asset-route.ts` 导出的 `checkHostRequestRejection`（`connection` 缺失/异常返回 `503`）。
2. 所有 POST 接口校验 `sec-fetch-site`（拒绝 `same-site` / `cross-site`）、严格 `Origin` vs `Host` 同源比对（忽略 `x-forwarded-host`）及双上限流式 JSON 请求体读取（超限 `413`）。
3. `authorizeSidebarFile` 强制拒绝远程 `hostId`、敏感凭据/私钥/`.env`/`$DSH_HOME` 路径、目标软链与写路径祖先软链；写入必须通过真实路径边界检查落在会话已授权的本地工作区根内。
4. 压缩包只读列目录、绝不解压落盘，gzip 流强制 `maxOutputLength: 64 MiB`，标记绝对路径/驱动器盘符/`..` 穿越条目；SQLite 强制 16 字节魔数头、只读打开、表名白名单、参数化 `LIKE` 查询与分页上限；Markdown 分栏预览禁止直出裸 HTML。
5. 所有 `/omnimux-viewer/asset` 响应固定输出 `X-Content-Type-Options: nosniff` 与 `Cross-Origin-Resource-Policy: same-origin`；未知/非媒体下载附加 `Content-Security-Policy: sandbox; default-src 'none'`。

## 回归验证

### DSH_HOME 非点文件拒绝与分块大请求 413 响应

- 输入范围：`dshHomeDir` 下的非点文件（如 `config.yaml`）以及无 `Content-Length` 头且超过 8 MiB 的 chunked POST 请求体。
- 性质：`isSensitiveFilePath` 对整个 `dshHomeDir` 目录树恒返回 `true` 并由读取接口返回 `403`；超限 chunked 流式请求返回 HTTP `413` 而不切断连接触发 `EPIPE`。
- 属性用例：`plugins/plugins/omnimux-viewer/tests/sidebar-security.test.ts`
- 撤回后失败：运行 `node --test plugins/plugins/omnimux-viewer/tests/sidebar-security.test.ts`，在撤回 `dshHomeDir` 全目录拦截后，`isSensitiveFilePath(stateFile, home)` 返回 `false`，断言 `false !== true` 失败；在流式超限调用 `req.destroy()` 时，客户端收到 socket 错误而非 `413`。
- 恢复后通过：同一命令和输入全部通过，退出码为 0。
