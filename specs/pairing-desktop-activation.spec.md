# 浏览器配对桌面端自动置前与专属唤起协议（`omnimux://` / `omnimux-dev://`）

关联工单：[#1455](https://github.com/omnimux-ai/omnimux-client/issues/1455)

## 假设

1. 桌面端 Host 通过现有 `desktopActions` 能力（`app/dsh-desktop-next/src/extensions.ts`）向插件暴露受限的 `revealWindow()` 与 `protocolScheme`（正式版 `omnimux`，开发版 `omnimux-dev`），经 Electron 子进程 IPC（`{ type: 'desktop-action', action: 'reveal' }`）转交主进程执行 `windows.openMain()` 与平台置前（macOS `app.show()` + `app.focus({ steal: true })`，Windows/Linux `restore()` + `moveTop()` + `focus()`），同时遵守 `displayless`、`e2eBackgroundMode` 与冷却限流（`1500ms`），即可在用户发起有效配对请求进入桌面指引页时直接把 OmniMux 桌面端拉到前台，消除“不知所云需要手动切窗口”的断点。
2. 正式版在 `app/dsh-desktop-next/package.json` `build.protocols` 注册 `omnimux`，开发版在 `scripts/stamp-dev-app.mjs` 中显式清除原有 `:CFBundleURLTypes` 并写入 `omnimux-dev`，Windows 打包版在主进程启动后按 `identity.protocolScheme` 调用 `app.setAsDefaultProtocolClient()`；两条通道完全隔离，避免开发版与正式版互抢深度链接。
3. 深度链接解析模块 `app/dsh-desktop-next/src/deep-link.ts` 严格执行 fail-closed 白名单：拒绝控制字符、凭据、协议不匹配、非根路径、未知动作（仅允许 `pair` 和 `open`）以及格式非法的 `request` 参数；深度链接仅作为只读激活信号把窗口拉到前台，绝不自动审批、绝不触发导航、绝不携带敏感令牌。
4. `omnimux-browser` 仅在 `GET /ext/pair/start` 未登录且请求处于 `pending` 状态时按 `2000ms` 单请求冷却期触发 `revealDesktop()`，并在指引页渲染受正则校验的 `#open-desktop` 主按钮（`omnimux://pair?request=...` 或 `omnimux-dev://pair?request=...`）；`HEAD`、过期/已处理/未知请求、跨站 hop-0 与已登录 `303 /ext/pair` 绝不触发置前；扩展侧在连不上本机端口时返回按端口推导的 `omnimux-dev://open` 或 `omnimux://open` 唤起按钮。

## 证伪方式

1. 桌面端单测验证 `parseDesktopDeepLink` 与 `extractDeepLinkFromArgv` 拦截非匹配协议、凭据、控制字符、`javascript:`/`http:`、未知动作、非根路径及非法 `request`；验证 `DesktopHostProcess` 与 `main.ts` 正确转发 `{ type: 'desktop-action', action: 'reveal' }`、`open-url` 与冷却限流并跳过 `displayless`；验证 `stamp-dev-app.mjs` 清除正式版 `omnimux` 并只写入 `omnimux-dev`。
2. 浏览器插件集成测试挂接真实 `@deepseek-ai/dsh-host-webserver` 与 `@deepseek-ai/dsh-client-connection`，验证有 `desktopActions` 时仅未登录有效 `pending` `GET` 触发一次置前并渲染 `#open-desktop`，冷却期内重复请求不重复置前，`HEAD`/过期/已登录 `303` 绝不置前；无 `desktopActions` 时省略 `#open-desktop` 并保持 `200` 正常渲染；扩展侧验证 `45120` 返回 `omnimux-dev://open`、`44120` 返回 `omnimux://open`。
3. 分别撤回 `pairing-routes.ts` 的 `revealDesktop`/`deepLinkUrl` 接入以及 `app/dsh-desktop-next/src/deep-link.ts` 或 `main.ts` 置前逻辑，确认对应业务断言真实失败，恢复后重跑全绿。
4. 合入后从干净 `origin/main` 打包 `OmniMux Dev.app`，通过 NAS 恢复目录升级本机 Dev，核对 `Info.plist` 仅含 `omnimux-dev`，并在 `127.0.0.1:45120` 实测 `/ext/pair/start?hop=1` 返回 `#open-desktop` 与真实桌面端置前效果。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security
- 决策边界：在保持 Issue #366（`/ext/pair*` `auth: 'required'`、一次性 CSRF、防点击劫持）和 `NextWebServer.permits` 桌面访问开关完全不降级的前提下，为配对链路补齐“Host 限流自动置前”与“正式版/开发版隔离的只读自定义协议唤起”；量化验收指标为非法深度链接拦截率 100%、Dev/Prod 协议串台率 0%、非有效 `pending GET` 误触发置前率 0%、合法链路单测与实测全部通过。

### 对标 1：Electron 官方深度链接与窗口激活契约 + 本仓 `dsh-desktop-next` 既有能力

- 来源：Electron（`open-url` / `second-instance` / `setAsDefaultProtocolClient` / `app.focus({ steal: true })`）与本仓 `app/dsh-desktop-next`
- 固定版本：Electron `44.11.5` 与本仓提交 `c37aeb01f`
- 证据引用：`app/dsh-desktop-next/src/extensions.ts#L69-L79`、`app/dsh-desktop-next/src/host-process.ts#L81-L136`、`app/dsh-desktop-next/src/main.ts#L166-L170`、`app/dsh-desktop-next/src/main.ts#L448-L456`、`app/dsh-desktop-next/scripts/stamp-dev-app.mjs#L15-L75`、https://www.electronjs.org/docs/latest/tutorial/launch-app-from-url-in-another-app
- 证据等级：source-read
- 许可证核验：MIT；仅遵循 Electron 官方 API 契约与本仓现有 IPC 模式，未复制第三方代码。
- 借鉴点：复用既有 `desktopActions` + `desktop-action` IPC 通道扩展只读 `reveal` 动作与 `protocolScheme` 元数据；在 `app.whenReady()` 之前注册 `open-url` 以覆盖冷启动；macOS 通过 `CFBundleURLTypes` 声明并在 `stamp-dev-app.mjs` 按通道覆写，Windows 通过 `setAsDefaultProtocolClient` 绑定对应协议。
- 不采用及原因：不新增插件直连的 HTTP 窗口控制端点，因为任何本机未鉴权调用者都能借机反复抢焦点；不让 Dev 包沿用 `omnimux://`，因为 LaunchServices 会按未知顺序唤起错版本。
- 反面样本或已知限制：macOS 独立全屏空间或 Windows 强防抢焦点策略下，自动置前可能退化为图标闪烁，因此需同时保留引导页上的系统级自定义协议按钮作为确定性兜底。

### 对标 2：VS Code / RFC 8252 桌面客户端自定义 URI 交接与不可信输入加固

- 来源：IETF RFC 8252（OAuth 2.0 for Native Apps）与主流桌面开发工具（VS Code）自定义 URI 协议安全实践
- 固定版本：RFC 8252（2017-10）与 VS Code URI Activation 规范（核查日期：2026-12-29）
- 证据引用：https://datatracker.ietf.org/doc/html/rfc8252#section-7.1 、https://code.visualstudio.com/api/references/activation-events#onUri
- 证据等级：source-read
- 许可证核验：IETF RFC / 公开文档规范；原创实现参数解析与校验逻辑。
- 借鉴点：将系统级自定义 URI 严格定位为“唤起桌面客户端并聚焦”的不可信外部输入；校验协议、主机动作白名单与参数格式，拒绝控制字符、凭据与任意路径；真正的配对授权决定仍留在已鉴权桌面端内的 `PairingApprovalOverlay` 由用户核码确认。
- 不采用及原因：不采用在 `omnimux://` URL 内直接携带授权令牌或执行自动审批的做法，因为自定义协议可被任意网页或本机应用发起，在未核码情况下自动完成绑定会重开配对劫持风险。
- 反面样本或已知限制：跨浏览器打开自定义协议时首次会弹出一次系统确认提示，属操作系统安全边界；结合“已运行桌面端先自动置前”，多数场景用户无需再次点击即可看到桌面审批悬浮卡。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅做浏览器引导页文案优化） | 零桌面端改版成本 | 桌面端仍在后台，用户仍需手动找窗口，冷启动完全无法唤起 | 用户在全屏浏览器中点击配对后以为卡住 | 放弃 |
| 方案 B（仅做自动置前） | 已运行桌面端体验顺滑、零系统确认框 | 桌面端未启动或跨全屏空间被拦截时无兜底按钮 | 扩展连接超时/桌面端被退出时无法一键拉起 | 放弃 |
| 方案 C（推荐方案：Host 限流自动置前 + `omnimux://` / `omnimux-dev://` 双通道唤起） | 覆盖已运行自动弹出、被拦截一键兜底与冷启动拉起三类场景；正式版与开发版严格隔离；零自动审批风险 | 需改动桌面壳并重打包开发版生效，首次点击自定义协议会弹一次浏览器确认框 | 无显示服务器或背景自动化测试模式下按设计跳过置前，依赖单元测试验证 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若自定义协议允许非白名单动作/协议或导致 Dev 唤起正式版，或 `HEAD`/过期/已登录请求触发窗口置前，或升级本机 Dev 后 `Info.plist` 含 `omnimux` 而非 `omnimux-dev`，即说明方案失效需回退重议。
- 最小实验：先完成桌面端 `deep-link.spec.ts` / `dev-package.spec.ts` / `main-lifecycle.spec.ts` 与浏览器插件 `pairing-start-and-overlay.spec.ts` 回归并执行撤回证伪，再升级本机 Dev 实测。
- 原创与许可证声明：全部新增代码与文档均为原创实现，未复制第三方代码或视觉资产；延续仓库既有协议声明。

## 回归验证

### 桌面端限流自动置前与引导页专属唤起按钮

- 输入范围：挂接真实 `@deepseek-ai/dsh-host-webserver`、`@deepseek-ai/dsh-client-connection` 与 `BridgeBrowser`，覆盖有/无 `desktopActions`、`GET`/`HEAD`、跨站 hop-0、未登录有效 `pending` `GET`、冷却期内重复 `GET`、已登录 `303 /ext/pair` 与未知/过期请求；桌面端 `main-lifecycle.spec.ts` 覆盖 `onReveal` 冷却限流与 `displayless` 跳过。
- 性质：仅未登录有效 `pending` `GET` 按 `2000ms` 单请求冷却期调用一次 `revealWindow()`，并在指引页渲染经校验的 `omnimux-dev://pair?request=...` 主按钮（零 `csrfToken`、零中点、零裸 Hex）；`HEAD`、跨站 hop-0、已登录 `303` 与过期请求绝不触发置前；无 `desktopActions` 时省略 `#open-desktop` 保持正常渲染。
- 属性用例：`plugins/plugins/omnimux-browser/tests/pairing-start-and-overlay.spec.ts`、`app/dsh-desktop-next/tests/main-lifecycle.spec.ts`
- 撤回后失败：屏蔽 `plugins/plugins/omnimux-browser/src/pairing-routes.ts` 的 `triggerDesktopReveal` 调用后运行 `npx vitest run tests/pairing-start-and-overlay.spec.ts -t "reveals desktop once per cooldown"`，退出码 `1`，业务断言失败：`AssertionError: expected "vi.fn()" to be called 1 times, but got 0 times`。
- 恢复后通过：恢复后同一命令退出码 `0`（`1 passed | 7 skipped`）；全量运行 `omnimux-browser` 30 个 Vitest 文件（423/423）、68/68 Node 测试、194 个扩展测试文件（1968 passed, 1 expected fail）与真实宿主 E2E 5/5 全部通过。

### 深度链接严格解析与正式版/开发版协议隔离

- 输入范围：`parseDesktopDeepLink` 覆盖正式版 `omnimux` 与开发版 `omnimux-dev`、`open`/`pair` 动作、跨通道混用、`http:`/`javascript:`、未知动作、非根路径、凭据、控制字符、非法与超长 `request`；`stamp-dev-app.mjs` 覆盖从含正式版 `omnimux` 的 `Info.plist` 覆写为 `omnimux-dev`；`DesktopHostProcess` 与 `extensions.ts` 覆盖 `{ type: 'desktop-action', action: 'reveal' }` IPC 转发与按通道发布 `protocolScheme`；扩展侧覆盖 `45120`/`44120` 端口连不通时分别返回 `omnimux-dev://open` 与 `omnimux://open`。
- 性质：非匹配协议、凭据、控制字符、未知动作、非根路径与非法 `request` 一律返回 `null`；开发版 `Info.plist` 清除原正式版 `CFBundleURLTypes` 并仅写入 `omnimux-dev`；`open-url` 仅在匹配通道与合法动作时激活并置前主窗口。
- 属性用例：`app/dsh-desktop-next/tests/deep-link.spec.ts`、`app/dsh-desktop-next/tests/dev-package.spec.ts`、`app/dsh-desktop-next/tests/main-lifecycle.spec.ts`、`plugins/plugins/omnimux-browser/extension/tests/pairing-launch-desktop.spec.ts`
- 撤回后失败：移除 `app/dsh-desktop-next/src/deep-link.ts` 中的 `DESKTOP_DEEP_LINK_REQUEST_ID_RE.test(requestId)` 校验后运行 `corepack yarn workspace dsh-desktop-next test tests/deep-link.spec.ts -t "invalid request id chars"`，退出码 `1`，业务断言失败：`AssertionError: expected { scheme: 'omnimux', …(2) } to be null`。
- 恢复后通过：恢复后同一命令退出码 `0`（`1 passed | 16 skipped`）；桌面端 `deep-link.spec.ts` 17/17 与 `dev-package.spec.ts`/`main-lifecycle.spec.ts`/`main-modules.spec.ts`/`profiles.spec.ts` 共 253 项全部通过（含 2 项既有平台 skip），`corepack yarn typecheck` 与 `dsh-desktop-next build` 通过。
