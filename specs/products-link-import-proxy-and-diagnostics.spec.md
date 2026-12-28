# 产品库链接导入受控代理 / Fake-IP 适配与失败原因分类

## 假设

当用户设备开启系统 HTTP/HTTPS 代理，或开启透明 TUN / Fake-IP 代理（RFC 2544 `198.18.0.0/15`）时，产品库「链接导入」面对全球任意第三方品牌官网与独立站，无法通过静态域名白名单穷举；在 `omnimux-products` 主动只读导入链路（网页源码抓取、通用实物商品图下载、数字产品双端首屏截图）中，仅对**非 IP 多段公网域名**的 `https:`/`wss:`（端口 443，强制公网 CA 证书校验与 SNI）放行规范 IPv4 `198.18.0.0/15` 解析，并继承宿主已发布的环境变量 HTTP/HTTPS 代理（逐跳先做目标 SSRF 校验、`Proxy-Authorization` 仅发往代理），配合结构化失败 `reason` 字段与双语可执行提示，可在守住私网/内网探测边界的前提下恢复正常解析并让用户准确识别失败根因。

## 证伪方式

1. 注入返回 `198.18.56.154` 的 DNS 解析器：若 `https:` 多段公网域名在 `omnimux-products` 主动导入链路被拒绝，或明文 `http:`/80 端口、裸 `198.18.x.x`、单标签主机、内网后缀（`.local`/`.internal`/`.lan`/`.corp`/`.intranet`/`.localnet`/`.private`/`.home`/`.arpa`）、IPv4-mapped IPv6 `::ffff:198.18.*`、混合私有 DNS 应答或 `https:` → `http:` 降级跳转被放行，则安全边界或适配假设被证伪。
2. 启动本地回环模拟 HTTP 代理：若 `allowEnvProxy: true` 下 `http:` 转发或 `https:` `CONNECT :443` 隧道未生效、把 `Proxy-Authorization` 泄漏给目标源站、未遵守 `no_proxy` / 环回绕过、SOCKS 槽位跨协议误回退到 HTTP 代理，或私网目标经代理发起请求，则代理假设被证伪。
3. 在开启真实 Fake-IP 的本机环境中执行 `importProductFromUrl` 抓取外部真实商品落地页（`https://www.lorealparisusa.com/makeup/eye/mascara/double-extend-beauty-tubes-blackest-black`），若仍因客户端本地拦截而失败，则假设被证伪。
4. 若五类失败原因（`proxy-blocked`、`site-blocked`、`timeout`、`network-unreachable`、`cloud-unavailable`）未完整透出到 HTTP 响应 `reason` 或双端界面提示，或引入了与现有 `error` 字段/HTTP 状态码不兼容的破坏性变更，则诊断假设被证伪。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security, contract
- 决策边界：仅覆盖 `omnimux-products` 用户主动触发的只读链接导入（网页抓取、通用实物图下载、数字首屏截图代理与 CDP 请求校验）及同源错误提示契约（含 `omnimux` 商品选择器调用方）；不放宽其他插件、Webhook、动态配置 URL、TikTok Shop `isTikTokShopCdnHost` 窄白名单或底层 `publicFetch()`/`createEphemeralPublicProxy()` 默认 fail-closed 行为；验收指标为安全反例全部拒绝、代理与 Fake-IP 正例全部通过、五类失败原因双语映射完整且无破坏性契约变更。

### 对标 1：`@deepseek-ai/dsh-http-proxy`

- 来源：`app/deepseek-harness/packages/util/http-proxy`（`omnimux-client` 子模块 `app/deepseek-harness`）
- 固定版本：`42235f1263a2e7bd2e07617d27f498dcbb77a261`（`dsh-v0.2.1-alpha.2`）
- 证据引用：`app/deepseek-harness/packages/util/http-proxy/src/policy.ts:1-260`、`app/deepseek-harness/packages/util/http-proxy/src/install.ts:90-180`、`app/dsh-desktop-next/src/system-proxy-core.ts:176-251`
- 证据等级：`source-read`
- 许可证核验：仓内已集成官方子模块（只读参考，不修改子模块、不复制代码）
- 借鉴点：宿主启动时已将系统或环境代理归一发布至 `process.env`（`http_proxy`/`https_proxy`/`no_proxy`），采用小写优先、强制环回绕过、显式拒收 SOCKS 槽位且不跨协议误回退的策略语义。
- 不采用及原因：不直接用全局 `undici` dispatcher 替代 `publicFetch`，因为全局 `fetch` 无法执行目标 SSRF 校验、逐跳 DNS IP 固定、TLS 证书与 SNI 强绑以及手动重定向逐跳复核。
- 反面样本或已知限制：纯透明 TUN/Fake-IP 模式下用户常不开启系统 HTTP 代理，单靠读取 `https_proxy` 无法覆盖无系统代理的 Fake-IP 场景。

### 对标 2：`nodejs/undici` (`EnvHttpProxyAgent`)

- 来源：`nodejs/undici`
- 固定版本：`v8.12.4`
- 证据引用：https://github.com/nodejs/undici/blob/v8.12.4/docs/docs/api/EnvHttpProxyAgent.md 及 `app/deepseek-harness/packages/util/http-proxy/package.json:36`
- 证据等级：`official-doc`
- 许可证核验：MIT（仅对照公开文档规范，原创零依赖 Node `http`/`https`/`tls` 实现）
- 借鉴点：参考标准 `http_proxy`/`https_proxy`/`no_proxy` 匹配规则、HTTP `CONNECT` 隧道语义及通配域名/端口绕过约定。
- 不采用及原因：不引入 `undici` 作为 `omnimux-products` 运行时依赖；拒绝其「`HTTPS_PROXY` 缺失或异常时无条件回退 `HTTP_PROXY`」以及缺乏目标 SSRF/内网后缀阻断的行为。
- 反面样本或已知限制：`EnvHttpProxyAgent` 默认信任所有目标主机，不做私网地址与内网后缀拦截，直接用于用户可控 URL 会打开代理转发型 SSRF 通道。

### 对标 3：`MetaCubeX/mihomo`（RFC 2544 Fake-IP DNS 机制）

- 来源：`MetaCubeX/mihomo`
- 固定版本：`2026-12-27`（RFC 2544 `198.18.0.0/15` 规范）
- 证据引用：https://wiki.metacubex.one/config/dns/（`enhanced-mode: fake-ip`、`fake-ip-range: 198.18.0.0/15`）
- 证据等级：`official-doc`
- 许可证核验：GPL-3.0（仅阅读公开配置文档分析网络协议行为，未读取或复制任何源码）
- 借鉴点：透明 TUN 代理将外网域名映射为规范 IPv4 `198.18.0.0/15` 并依赖 TLS SNI 路由出站，指导本仓用「仅限 `https:`/`wss:` 端口 443 + 默认公网 CA 证书校验 + 多段公网域名护栏」补偿 DNS 层公网 IP 可见性缺失。
- 不采用及原因：绝不照搬「全面放开 `198.18.0.0/15`（含明文 `http:` 或裸 IP）」的宽松放行做法。
- 反面样本或已知限制：若企业内网设备安装了受信任的自签根证书且代理软件把公司内网域名接管进 Fake-IP，仅靠 TLS 证书校验无法区分公司内网 HTTPS，仍需代理端 `fake-ip-filter` 或绕过局域网规则配合。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：继续静态域名白名单） | 安全边界变动为零，零回归风险 | 无法穷举全球品牌官网与独立站，用户开启 Fake-IP 时非 TikTok Shop 链接仍大量失败 | 任意第三方独立站（如海外品牌官网）解析为 `198.18.x.x` 即被本地拦截 | 放弃 |
| 方案 B（仅支持系统 HTTP/HTTPS 代理，继续拦截全部未列域名 Fake-IP） | 保留现有纯白名单 Fake-IP 策略 | 无法解决只开透明 TUN + Fake-IP、未开系统 HTTP 代理的常见用户配置 | 开启 TUN/Fake-IP 且无 `https_proxy` 时，网页抓取、主图下载和首屏截图仍全败 | 放弃 |
| 方案 C（推荐：产品库主动导入受控支持系统代理 + 仅限 HTTPS 公网证书校验的 Fake-IP 适配 + 失败原因分类） | 同时覆盖系统 HTTP(S) 代理与透明 Fake-IP 场景，拆分 5 类清晰错误提示，维持默认底层 fail-closed | 需同步修订安全边界契约；对装有企业自签根证书的内网 HTTPS 存在残余边界 | 纯明文 `http:` 老站与强反爬/需登录页面仍需云端阅读或人工补录 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在严格安全反例（明文 `http:` Fake-IP、裸 `198.18.x.x`、单标签/内网后缀、IPv4-mapped IPv6、混合私有 DNS、降级跳转、`Proxy-Authorization` 泄漏、SOCKS 跨协议回退、私网目标走代理）中出现任意一例放行，或真实 Fake-IP 网络下 `https:` 商品页仍因客户端本地拦截失败，则当前方案设计有误须回退重评。
- 最小实验：先落地零依赖 `proxy-policy.js`、`public-fetch.js` 与 `cdp-client.js` 扩展并跑通单测及本地模拟代理隧道测试，再在本机真实 Fake-IP 网络对 `https://www.lorealparisusa.com/makeup/eye/mascara/double-extend-beauty-tubes-blackest-black` 执行 `importProductFromUrl` 实测校验字段提取结果。
- 原创与许可证声明：本变更全部代码与测试均为本仓原创零依赖实现（基于 Node 内置 `node:http`、`node:https`、`node:tls`、`node:net`、`node:dns/promises`），未复制任何第三方代码、文案或视觉资产。

## 旧标准变更

- `plugins/plugins/omnimux-products/src/client/url-import-bar.test.js` :: `reads the empty-page answer as its own message, not a generic failure`
  - 原断言：`assert.match(read('ProductFormFields.jsx'), /result\.body\?\.error === 'link-import-empty' \? 'add\.urlImport\.empty' : 'add\.urlImport\.failed'/)`
  - 变更理由：原实现将除 `link-import-empty` 外的所有错误硬编码映射为 `add.urlImport.failed`，无法区分代理阻断、站点拦截、超时、网络不可达和云端不可用五类根因。本改动将其提取为可测纯函数 `importErrorKeyOf(body)`，同时保留 `link-import-empty` 映射到独立提示 `add.urlImport.empty`。
  - 新期望证据：在同一用例中改为校验 `importErrorKeyOf({ error: 'link-import-empty' }) === 'add.urlImport.empty'` 且 `ProductFormFields.jsx` 通过 `importErrorKeyOf(result.body)` 选择提示键，并新增用例逐项断言 `invalid-url`、5 类 `reason` 与未知错误兜底映射。

## 回归验证

### 代理策略与域名校验（`proxy-policy.js`）

- 输入范围：标准公网多段域名（`https:`/`wss:`）、明文 `http:`/`ws:`、裸 IP 与 `198.18.x.x`、单标签主机、内网后缀（`.local`/`.internal`/`.lan`/`.corp`/`.intranet`/`.localnet`/`.private`/`.home`/`.arpa`）、环境变量代理（大小写优先级、`no_proxy` 通配/端口/环回、SOCKS/非法 URL、带凭据代理 URL）以及私网/内网目标 URL。
- 性质：`isHttpsSyntheticProxyAllowed` 仅允许 `https:`/`wss:` 的非 IP 多段公网域名；`resolveEnvProxyForUrl` 绝不把私网或内网目标路由至代理，SOCKS 槽位显式拒收且不跨协议回退，环回强制绕过，凭据仅用于代理授权头。
- 属性用例：`plugins/plugins/omnimux-products/src/proxy-policy.test.js`
- 撤回后失败：将 `isHttpsSyntheticProxyAllowed` 中 `https:`/`wss:` 协议限制暂撤后运行 `node --test plugins/plugins/omnimux-products/src/proxy-policy.test.js`，退出码 `1`（5 pass / 1 fail），用例 `allows multi-label public domains for HTTPS/WSS Fake-IP only` 报 `AssertionError [ERR_ASSERTION]: http www.lorealparisusa.com`。
- 恢复后通过：恢复协议限制并运行同一命令，退出码 `0`（6 pass / 0 fail）。

### `publicFetch` 受控 Fake-IP 与系统 HTTP/HTTPS 代理隧道

- 输入范围：`allowHttpsSyntheticProxy: true` 下 `https:` 与 `http:` 目标解析到 `198.18.56.154`、裸 `198.18.56.154`、`.local`/单标签主机、`::ffff:198.18.56.154`、混合 `[198.18.56.154, 127.0.0.1]`；`allowEnvProxy: true` 下回环模拟 HTTP 代理的 `http:` 绝对 URI 转发、`https:` `CONNECT :443` 隧道、代理凭据隔离、`no_proxy` 绕过、代理拒收 CONNECT 与私网目标拒绝。
- 性质：仅 `https:` 非 IP 多段公网域名在显式开启时放行规范 IPv4 `198.18.0.0/15` 并校验 TLS 证书与 SNI；明文 `http:` Fake-IP 以 `code: 'proxy-fake-ip-blocked'` 拒绝；代理授权头仅发送给代理且绝不透传至目标源站；代理失败以 `code: 'proxy-connect-failed'` 报告。
- 属性用例：`plugins/plugins/omnimux-products/src/public-fetch.test.js`
- 撤回后失败：将 `publicLookup` 中的 `allowSyntheticByHttps` 暂置 `false` 后运行 `node --test plugins/plugins/omnimux-products/src/public-fetch.test.js`，退出码 `1`（12 pass / 1 fail），用例 `allowHttpsSyntheticProxy allows only HTTPS multi-label public domains on canonical 198.18.0.0/15` 失败（`remote host resolved to a non-public address`）。
- 恢复后通过：恢复 `allowSyntheticByHttps` 判定并运行同一命令，退出码 `0`（13 pass / 0 fail）。

### 数字首屏截图 CDP 与临时本地代理 SSRF 边界

- 输入范围：`isSafeBrowserRequestUrl` 与 `createEphemeralPublicProxy` 在 `allowHttpsSyntheticProxy: true` 和 `proxyEnv` 配置下的 `https:`/`wss:`/`CONNECT :443` 正例，以及 `http:`/`CONNECT :80`、裸 `198.18.x.x`、`.local`/`.corp`、混合私有 DNS、回环/元数据目标反例。
- 性质：默认调用保持 fail-closed；显式开启时仅对 `https:`/`wss:` 与 `CONNECT :443` 公网多段域名放行 Fake-IP 与上游 HTTP 代理隧道，明文 HTTP 与所有私网/内网/元数据目标始终返回拒绝且不建立上游连接。
- 属性用例：`plugins/plugins/omnimux-products/src/cdp-ssrf.test.js`
- 撤回后失败：将 `resolvePublicAddresses` 中的 `allowSynthetic` 暂置 `false` 后运行 `node --test plugins/plugins/omnimux-products/src/cdp-ssrf.test.js`，退出码 `1`（6 pass / 1 fail），用例 `allows HTTPS/WSS/CONNECT:443 fake-IP only when opted in while keeping HTTP/literal/internal/mixed blocked` 触发 `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal`。
- 恢复后通过：恢复 `allowSynthetic` 判定并运行同一命令，退出码 `0`（7 pass / 0 fail）。

### 链接导入失败原因分类与双端提示映射

- 输入范围：5 类失败原因（`proxy-blocked`、`site-blocked`、`timeout`、`network-unreachable`、`cloud-unavailable`）、`https:` → `http:` Fake-IP 降级跳转、`link-import-empty`、`invalid-url`、无 `reason` 的历史响应体及双语字典。
- 性质：`LinkImportError.reason` 与 `POST /omnimux/products/import-from-link` 响应体 `reason` 严格按确定优先级分类并保持既有 `error` 与 HTTP 状态码不变；`omnimux-products` 双语提示（`url-import-bar.test.js`）、`link-importer.test.js` 分类用例与 `omnimux` 商品选择器调用方（`product-create-api.test.js`）均按 `reason` 输出准确无中点分隔符的提示。
- 属性用例：`plugins/plugins/omnimux-products/src/http-routes-diagnostics.test.js`
- 撤回后失败：移除 `http-routes.js` 响应体中的 `reason` 透传后运行 `node --test plugins/plugins/omnimux-products/src/http-routes-diagnostics.test.js`，退出码 `1`（1 pass / 2 fail），用例 `includes structured reason on all five classified link-import-failed errors` 与 `includes empty-content and invalid-url reasons with their existing HTTP status codes` 均触发 `AssertionError [ERR_ASSERTION]: Expected values to be strictly equal`。
- 恢复后通过：恢复 `reason` 透传并运行同一命令，退出码 `0`（3 pass / 0 fail）。
