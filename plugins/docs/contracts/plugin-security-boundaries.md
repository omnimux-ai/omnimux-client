---
title: "插件与宿主运行时安全边界契约"
id: "contract-plugin-security-boundaries"
type: "contract"
status: "living"
authority: "L1"
date: "2026-11-27"
updated: "2027-01-02"
---

# 插件与宿主运行时安全边界契约

本契约沉淀全仓安全加固（`#368`）确立的 6 类运行时安全不变量，适用于所有桌面壳 WebServer、执行中枢与业务插件的新增及重构代码。

## 1. Host HTTP / WebSocket 路由鉴权（Fail-Closed）

- 所有非匿名插件路由与社区市场路由必须显式声明 `auth: 'required'`（或 `'deny'`），不得依赖未标注路由默认放行；确需免登录的静态/握手端点须显式标明 `auth: 'anonymous'` 并在评审中说明原因。
- 路由处理器须独立校验 `connection.requestRejection(req)`（兼容已鉴权 `peer` 对象），当 `connection` 服务缺失或抛错时必须 **fail-closed 返回 `503`**，禁止静默放行。
- 回归测试必须覆盖：未鉴权请求 `401`/`403`、`connection` 缺失 `503`、合法 `peer` 放行。

## 2. 公网出站请求 SSRF 与 DNS IP 固定

- 所有接受外部或用户可控 URL 的服务端出站请求（图标代理、网页 OG 抓取、媒体/视频下载等）必须：
  1. 仅允许 `https:`（仅明确需要时允许 `http:`），拒绝内嵌凭据（`user:pass@`）与非预期端口。
  2. 拒绝 IPv4 与完整 8-word IPv6 私有/环回/链路本地/元数据/保留段（含 `100.64.0.0/10`、IPv4-mapped/compatible IPv6、NAT64、6to4 等）及非规范数字 IPv4。
  3. 对域名执行带超时上限的 fail-closed DNS 解析，并将**已校验的 IP 直接固定到 Socket 连接**（`http(s).request` 自定义 `lookup` + TLS `servername` SNI，`agent: false`），杜绝先验 DNS 再调用无固定 `fetch` 的 TTL=0 DNS 重绑定（TOCTOU）窗口。
  4. 禁用自动跳转（`redirect: 'manual'`），限制最大跳数（默认 ≤ 5 跳），每跳重新执行语法 + DNS + IP 固定校验；跨源重定向必须剥离 `Cookie` 与 `Authorization` 头。
  5. 同时校验 `Content-Length` 与流式读取字节上限，超限中止流并返回 `413`。
  6. **透明代理 Fake-IP 受控例外（`allowSyntheticProxy`）**：本机启用透明 TUN / Fake-IP 代理时，默认仍仅允许通过共享模块 `plugins/packages/host-kit/src/ssrf.js` 的 `allowSyntheticProxy` 回调，对**源码编译期固化的已审查公网域名**放行解析为规范 IPv4 `198.18.0.0/15`（RFC 2544），并继续执行逐跳 DNS IP 固定与 TLS SNI 校验。严禁默认放行字面量 `198.18.x.x` URL、动态配置域名（如用户自定义 `OMNIMUX_SITE_URL`）、多租户通配域名（如 `*.workers.dev`、`*.bytednsdoc.com`）、IPv4-mapped IPv6（`::ffff:198.18.*`）以及混有非代理私有地址的 DNS 混合应答。
     - **产品库用户主动只读导入受控例外（`omnimux-products`）**：仅限用户主动触发的只读链接导入链路（网页源码抓取、通用实物商品图下载、数字产品双端首屏截图）可显式开启 `allowHttpsSyntheticProxy`，且必须同时满足：① 仅限 `https:`/`wss:` 与标准端口 `443`，强制默认公网 CA TLS 证书校验（`rejectUnauthorized: true`）与 `servername` SNI，明文 `http:` 与 `80` 端口严禁放行 Fake-IP；② 仅限非 IP 的多段公网域名形状，拒绝裸 IP（含 `198.18.x.x`）、单标签主机名及内网后缀（在 `host-kit` 既有后缀基础上追加 `.lan`、`.corp`、`.intranet`、`.localnet`、`.private`、`.home`、`.arpa`）；③ 仅放行规范点分四段 IPv4 `198.18.0.0/15`，继续拒绝 `::ffff:198.18.*`、非规范数字 IPv4 与任何混有非代理私有/环回/链路本地地址的 DNS 应答；④ 禁用自动跳转并逐跳复核（≤ 5 跳），`https:` → `http:` 降级跳转自动失去 Fake-IP 豁免；⑤ 既有解压/响应体字节上限、超时上限与文件魔数校验不变；⑥ TikTok Shop 图床下载继续维持更窄的 `isTikTokShopCdnHost` 白名单，底层 `publicFetch()`、`createEphemeralPublicProxy()`、`isSafeBrowserRequestUrl()` 默认调用保持 fail-closed。
  7. **用户主动产品导入路径的受控系统 HTTP/HTTPS 代理**：`omnimux-products` 主动链接导入（网页抓取、商品图下载、数字首屏截图临时本地代理）可显式读取宿主已发布的 `https_proxy`/`http_proxy`/`all_proxy`/`no_proxy` 环境变量（仅支持 `http:`/`https:` 代理协议，小写优先，强制环回绕过，拒收 SOCKS 槽位且不跨协议误回退）。路由至代理前必须先对目标 URL 及每一跳重定向完成 SSRF 与公网域名校验（继续拒绝私网、环回、元数据、内网后缀、单标签主机、非标准端口与内嵌凭据 URL）；`Proxy-Authorization` 仅发往代理服务器且不得写入日志或转发给目标源站；HTTPS 目标须通过 `HTTP CONNECT <host>:443` 隧道建立端到端 TLS（`servername` 与默认公网 CA 证书校验）。其他插件、自定义 Webhook 与动态配置 URL 不适用此例外。

## 3. 本地文件与受管配置路径边界

- HTTP 写入接口不得接受客户端直接提交本地文件路径（如 `allowLocalPath: false`）或覆盖服务端自有路径字段（如 `local_paths`），必须经受控上传的 `media_id` 等间接标识引用。
- 任何本地文件读写、转码（`ffmpeg`）、自定义安装目录（`installRoot`、`skillsDir`）或子目录拼接，必须检查路径段白名单（拒绝对路径、`..`、空字节、Windows 驱动器前缀），并对**目标及所有祖先目录**执行 `lstatSync`（拒绝符号链接）与 `realpathSync` 受管根包含校验；拒绝 `.ssh`、`.aws`、`.gnupg`、`.env`、`/etc` 等敏感路径。
- 本地 Unix Socket 通信须校验文件权限模式与属主匹配，禁止通过配置覆盖受管二进制可执行路径。

## 4. 媒体输出、Markdown 与不可信网页内容隔离

- 媒体导入与代理不得轻信扩展名或请求头 `Content-Type`，必须按文件魔数嗅探仅放行安全位图/音视频格式，拒绝 `image/svg+xml`、HTML 与脚本类型（`415`）。
- 所有媒体/图标响应统一附带 `X-Content-Type-Options: nosniff`、`Content-Security-Policy: sandbox; default-src 'none'` 与 `Cross-Origin-Resource-Policy: same-origin`；存量非安全文件必须降级为 `application/octet-stream` 并附 `Content-Disposition: attachment`。
- 富文本 / Markdown 渲染禁止直出裸 HTML，须同时具备安全渲染器与白名单 HTML 清洗（防范标签走私与双重转义），且前端不可信 `<a href>` / `src` 必须拦截 `javascript:`、`data:`、`vbscript:`、`file:` 协议。
- 拼入大模型 Prompt 的第三方网页字段必须包裹在显式数据边界标签（如 `<untrusted_page_data>`）中，并剥离内容内的同名闭合标签。

## 5. 同源校验、CSRF 与跨上下文消息隔离

- 变更状态或敏感本地接口的同源守卫仅允许 `sec-fetch-site: same-origin | none`（或缺失且经严格 `Origin`/`Host` 核对），**必须拒绝 `same-site` 与 `cross-site`**；禁止信任可伪造的 `x-forwarded-host`，比对 `Origin` 时须校验规范格式（无路径/凭据）与精确有效端口。
- 审批类交互（如扩展配对）须绑定单请求高熵随机 CSRF Token（`timingSafeEqual` 恒定时间比对）并输出 `X-Frame-Options: DENY`、`CSP: frame-ancestors 'none'` 与 `Referrer-Policy: no-referrer`。
- 浏览器扩展 CORS 禁止无条件放行 `chrome-extension://*` / `moz-extension://*` / 通配 `OPTIONS`，须要求显式来源白名单或恒定时间校验的配对桥接令牌；扩展新装默认权限遵循最小权限（`unrestrictedBrowserAccess: false`）。
- 浮窗 `postMessage` 必须同时校验 `event.source === window.parent` 与 `http(s)` 父页来源（优先 `ancestorOrigins[0]`、回退 `document.referrer`），对载荷字段做白名单与长度约束；涉及特权动作（如 `MEDIA_ATTACH_REQUEST`、DOM 写入 `FILL_FLOAT_HOST_DOM`）须由扩展后台凭 `grant` 令牌或 `isOwnFloatingPanel` 权威校验，不得由页面消息直接携带操作权限或文本载荷。

## 6. 供应链完整性、归档解压与请求体配额

- 客户端更新包与托管运行时归档（如 ComfyUI）必须采用 fail-closed 64-hex SHA-256 校验（空哈希/格式错误直接拒绝，落盘缓存启动前复核）；桌面安装器启动前须校验非符号链接常规文件与 SHA-256，并在 macOS 校验 `codesign --verify --deep --strict` 与 `TeamIdentifier`，在 Windows（当前按 `app/AGENTS.md` 未购付费 Authenticode 签名）校验 PE `VersionInfo`（`ProductName` / `ProductVersion`）。
- 归档解压必须设置条目数、单文件字节数、总解压字节数、路径深度、压缩比上限，并向 zlib 传入 `maxOutputLength` 防内存耗尽，同时拒绝路径穿越与重复条目。
- 本地 JSON / 表单 POST 接口必须对 `Content-Length` 与流式累加字节做双上限控制，超限返回 `413`；磁盘缓存（如头像缓存）须设条目数与总容量 LRU 上限。

## 已知存量差距与收敛方向

- **共享 SSRF 模块已抽离，历史手写路径待持续收敛**：核心 SSRF、IPv6 严格白名单、DNS IP 固定与 `allowSyntheticProxy` 受控代理例外已收敛至共享模块 `plugins/packages/host-kit/src/ssrf.js`，并由 `omnimux`（含 `source-loader.js` 及其上层 `media/stt-audio.js`）、`omnimux-assets`、`omnimux-social` 与 `omnimux-video` 等消费；`plugins/plugins/omnimux-inspiration/src/downloader.js`、`plugins/plugins/omnimux-inspiration/src/scraper-fallback.js`、`plugins/plugins/omnimux-workflow/src/workflow/videoExtraction/urlGuard.ts` 及 `app/dsh-desktop-next/src/upstream-family/file-actions.ts` 已完成单点安全补齐，但部分历史路径仍保留本地手写校验或固定连接工具，后续应继续收敛至共享模块。
- **静态门禁**：`node scripts/workspace-check.mjs --check` 读取 Git 索引，拒绝指向仓外的已跟踪软链和真实操作者家目录路径（macOS、Linux、Windows）。新增文件或改动在暂存后纳入检查。
- **路由检查范围**：门禁检查插件 `src/` 中直接调用 `webServer.register` 的生产源码。路由对象需明确给出 `auth`（三种固定策略或同步策略回调），并把可能覆盖它的展开写在前面。浏览器配对使用路由工厂，门禁同时核对工厂实际返回的描述对象。回调授权条件、路由别名与处理器中的 `connection.requestRejection` 由评审和回归测试核对。

## 7. 宿主 `tools/pre-execute` 运行时硬护栏与高危操作审批

- 执行中枢（`plugins/plugins/omnimux/src/tools/runtime-guard.js`）在 `tools/pre-execute` 最前置（`prepend: true`）挂载四类运行时策略，不新增宿主服务名，`homeDir` 与 `dshHomeDir`（`hubHomeDir()`）保持独立：
  1. **敏感凭据路径与命令硬拒（`kind: 'deny'`）**：对路径/命令参数（含 `pathOrUrl`、`mediaPaths`、`coverPath`、`sourcePaths`、`filePaths` 等，跳过 `content`/`old_string`/`new_string`/`prompt` 等正文/代码字段）执行去混淆与规范化（含 `~`、`$HOME`、`$DSH_HOME`、`%USERPROFILE%`、`%DSH_HOME%`、PowerShell `$env:*` 与 `..` 路径穿越），拒绝访问 `.ssh`、`.aws`、`.gnupg`、`.kube`、`.docker/config.json`、`.netrc`、`.npmrc`、`.pypirc`、`.git-credentials`、`Library/Keychains`、私钥材料（`.pem`/`.p12`/`.pfx`/`.p8`/`.jks`/`.keystore`/`.ppk`/`.kdbx`/`.key`/`id_rsa`/`id_ed25519_sk` 等，豁免模板后缀）、非模板 `.env*` / `*.env` 以及 `$DSH_HOME` 下的凭据/令牌/Cookie 文件，并拦截 `printenv`、`env` dump、`export -p`、`/proc/*/environ`、带参数 `op read` 与 `security find-*-password` 命令。
  2. **外部发布审批门禁（`kind: 'ask'`）**：对非 `dry_run` 的 `omnimux_publish_create`（`dry_run: true` 已由 `createPost` 实现无副作用预检）与 `social_publish_manage` 实时发布动作（`confirm_publish`、`publish_now`、`schedule_publish`、`reschedule`，尚未实现 `dry_run` 不予豁免）返回 `{ kind: 'ask', reason, displayReason: { en, zh } }`，交由宿主 `ToolsService.serviceAsk()` 路由 `ctx.approval.request()` 并按 fail-closed 语义仅放行 `'allowed-once'`。
  3. **高额/批量/未知价格媒体提交审批门禁（`kind: 'ask'`）**：对非 `dry_run` 且非 `task_id`/`task_ref` 续查的 `omnimux_{image,video,audio}_submit`，通过 `evaluateCatalogMediaCost` 正确解包 `accountCatalog.resolve().snapshot`、拆分内联 `model@group` 与 BYOK 渠道组；在批量数 `>= 4`、`max_points > 50`、非有限数量/上限（如 `Infinity`）、快照预估点数 `> 50`、价格未知/快照或默认模型不可解析且未显式 `allow_unknown_cost`/`max_points` 或费用评估失败时返回 `{ kind: 'ask' }`。
  4. **工作流运行审批门禁（`workflow_run`）**：对非 `dry_run` 且未传 `execution_id` 的 `workflow_run`，经现有 `omnimux-workflow` 服务的只读 `estimateRunCost(args, exec)` 评估目标子图；豁免 `dry_run: true`、`execution_id` 续查、无媒体生成节点的纯免费画布（`status: 'free'`）及非法/未就绪/未绑定项目画布（`status: 'invalid'`，保留工具自身结构化自愈报错）。对其余执行路径复用同一阈值：非法/非有限 `max_points` 或 `max_points > 50`、存在未知报价节点（恒定 `allowRemember: false`，不得被 `allow_unknown_cost` 或 `max_points` 绕过）、媒体节点或按 `n` 展开的多图任务数 `>= 4`（含 BYOK 节点）、预估总点数 `> 50`，以及评估器缺失、抛错或返回非法/非有限载荷时均 fail-closed 返回 `{ kind: 'ask' }`（或经交互确认卡拦截）。
