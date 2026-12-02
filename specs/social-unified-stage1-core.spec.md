# 统一社媒运营插件阶段一（`omnimux-social` 核心底座）规格

- **关联工单**：Issue #564（Stage 1 of 3）
- **所属包**：`plugins/plugins/omnimux-social`
- **发布档位**：`alpha`（仅开发目标同步物料化；Stage 3 验收后晋升并退役旧插件）
- **存储域**：`$DSH_HOME/omnimux/social/`（独立于 `$DSH_HOME/omnimux/pibrowse/` 与 `$DSH_HOME/omnimux/accounts.json`）
- **工作台入口**：Tab ID `omnimux-social:workbench`，侧栏收敛条目与官方「更多」菜单项 `social`（`社媒运营`）

## 目标与架构边界

在 `omnimux-social` 中落地统一社媒运营工作台阶段一核心底座，提供账号矩阵管理、防关联一致性静态预检与去壳指纹浏览器运行环境：

1. **后端引擎抽象（`BrowserEngineDriver` + `PiBrowseDriver`）**：
   - 将浏览器运行时能力抽象为可替换驱动接口 `BrowserEngineDriver`，阶段一首版通过 `PiBrowseDriver` 复用本地 out-of-process Sidecar（Unix Domain Socket `0o600`）与宿主原生 `ctx.mcpManager` stdio MCP（`omnimux-social-browser`）。
   - 严格保持 AGPL-3.0-or-later `out-of-process-sidecar-and-mcp` 边界，绝不捆绑 Widevine CDM，绝不自动绕过验证码或双因素认证，绝不泄露代理密码、团队私钥或会话 Cookie。
   - **修复既有 `omnimux-pibrowse` 三项缺陷**：
     - 启动时若 `config.autoStartSidecar === true` 且可执行体就绪，异步拉起 Sidecar；
     - `TeamClient.shareLocalProfile` 在 `localProfile.proxy === null && localProfile.proxy_id` 时主动查询 `proxies.list` 补齐代理后再做 `sealProxyCredentials` 并清零明文；
     - `TeamClient` 的分布式锁记录 `activeLocks` 原子持久化至 `$DSH_HOME/omnimux/social/team-locks.json`（`0o600`），重启水合、过期淘汰，解锁或断开时清除。
2. **账号矩阵与权限红线（`AccountsStore` + `ConsistencyGuard`）**：
   - 管理社媒账号实体（平台 `tiktok`/`x`/`youtube`/`instagram`、账号句柄、分组、绑定指纹容器 `profileId`、绑定代理 `proxyId`、登录态 `logged_in`/`expired`/`needs_login`/`unknown`/`suspended`、启用状态及 AI 可用开关 `agent_usable`）。
   - **Owner Lock 硬守卫**：`agent_usable` 仅允许从直接 UI 会话（`caller === 'ui'`）变更；Agent 调用尝试修改 `agent_usable` 或修改二进制自定义路径 `configure_paths` 一律拒绝并返回 `403 account-permission-owner-only` / `permission-denied`。
   - **`ConsistencyGuard` 静态一致性检查**：离线核验账号代理国家与绑定容器时区、语言的一致性，并检测同平台多活跃账号共享同一代理或出口 IP 密度（`high` / `warn` / `pass`）。
3. **双面同源与破坏性确认**：
   - HTTP 路由 `/omnimux/social/*` 与 6 个静态 `social_*` Agent 工具共享同一 `SocialDispatcher`，删除账号/代理/规则/扩展/清理缓存/断开团队同步均强制要求 `confirm: true`。
4. **前端阶段一工作台（2 页签）**：
   - 顶部统一消费 `dsh-ui-kit` 的 `PageHeader` 与 `Tabs`，阶段一开放 `账号矩阵` 与 `运行环境` 两个等长 4 字主工作区（Stage 2 接入 `内容发布` 与 `风控守卫`），全部使用官方 `--dsw-alias-*` / `--dsw-specific-*` Token，零中点字符，无冗余副标题。

## 假设

1. 抽象 `BrowserEngineDriver` 与独立 `$DSH_HOME/omnimux/social/`、`omx-soc-<uid>.sock`、`omnimux-social-browser` 命名空间，可使 `omnimux-social` 在 Stage 1/2 期间与既有 `omnimux-pibrowse` / `omnimux-accounts` 共存且零端口、锁文件或配置冲突。
2. 修复 `autoStartSidecar`、`shareLocalProfile`（按 `proxy_id` 回查代理池）与 `activeLocks` 原子持久化后，团队共享代理封包与重启锁恢复均可离线确定性复现且通过双向证伪测试。
3. 在同一 `SocialDispatcher` 内强制执行 `caller === 'agent'` 不可修改 `agent_usable`（返回 `account-permission-owner-only`）与破坏性动作 `confirm: true` 校验，可确保 Web UI 与 Agent 工具双面权限语义完全一致。
4. 客户端严格遵守 `.omx-stage-scroll` / `.omx-stage-sticky`、`--dsw-*` 白名单及 `UI01~UI12`，可在亮/暗双主题、1380px 桌面端与 390px 窄屏下无横向溢出、无控制台报错且通过全部仓内静检门禁。

## 证伪方式

1. **单测与回归双向证伪**：执行 `corepack pnpm --filter omnimux-social test`，验证账号 CRUD 与 `agent_usable` 权限锁、`ConsistencyGuard` 规则、PiBrowse 三项修复回归测试及 HTTP/工具双面契约；对关键断言执行反向改动确认必红后再恢复。
2. **全量构建与仓内门禁**：执行 `corepack pnpm install`、`corepack pnpm --dir plugins run build:all`、`corepack pnpm --dir plugins run registry:build`、`node scripts/bundle-lock.mjs`、`node scripts/workspace-check.mjs --check`、`corepack pnpm --dir plugins run verify:gates`、`corepack pnpm --dir plugins run registry:verify` 与 `node app/scripts/plugin-tiers.mjs --check`，全部零退出码通过。
3. **E2E 与真实 Dev 实测**：运行包内 HTTP/Stage E2E 测试，并在合并后使用隔离 `--dev` 同步及 `ego-browser` 验证「社媒运营」入口、`账号矩阵` <-> `运行环境` 切换、账号建档/一致性检查/`agent_usable` 开关/删除流程、亮暗双主题及 390px 窄屏布局，确认零控制台错误并清理测试账号。

## 新用户基线

1. 全新安装用户在未安装 `fury-agent` 或 Chromium Core、或处于非 `darwin-arm64` 平台时，可立即正常打开 `社媒运营` 工作台，完整创建和管理多平台社媒账号、执行 `ConsistencyGuard` 静态防关联预检、配置本地节点列表并查看清晰的中文安装/平台兼容引导或通过 UI 手动指定受信任二进制路径；不会伪造浏览器就绪态，也不会引用任何开发机本地路径、内置密钥或回环模型地址。
2. 需要实际拉起隔离指纹浏览器窗口、执行 `probeLogin` 活体探测或启用团队端到端同步时，用户在「运行环境」引导下安装已校验 SHA-256 的 `fury-agent` 与 Chromium Core，或手动指定合法路径。

## 旧标准变更

- `plugins/scripts/sync-release-policy.test.mjs` :: `uses the lifecycle registry as the exact Alpha plugin and tool-prefix source`
  原断言：期望 `alphaPluginIds` 仅包含 6 个 Alpha 插件、`alphaToolPrefixes` 仅包含对应 6 个前缀（尚不含 `omnimux-social`）。
  必须改的理由：阶段一（Issue #564）新增内置 `alpha` 插件 `omnimux-social`（工具前缀 `social_`），生命周期真源 `plugins/plugins/omnimux/src/plugin-lifecycle.json` 已加入该条目，测试必须与生命周期真源保持 1:1 对账（待阶段三正式退役旧插件后再从列表移除旧条目）。
  新期望证据：`node --test plugins/scripts/sync-release-policy.test.mjs` 与 `node app/scripts/plugin-tiers.mjs --check` 全绿，断言 `alphaPluginIds` 含 `omnimux-social` 且 `alphaToolPrefixes` 含 `social_`。

- `plugins/scripts/sync-release-policy.test.mjs` :: `leaves Bots absent during default Dev sync and keeps the other Alpha plugins`
  原断言：`devOnlySet` 仅对 `omnimux-pibrowse` 与 `omnimux-tiktok-selection` 验证未构建夹具下的默认 Dev 同步与 `lib/client.js` 物化。
  必须改的理由：阶段一新增需执行 `scripts/build-client.mjs` 并仅在开发版（Dev）物料化的 `alpha` 客户端插件 `omnimux-social`，默认 Dev 同步验证集合必须覆盖 `omnimux-social` 以防漏构建或误入正式版（Prod）。
  新期望证据：`node --test plugins/scripts/sync-release-policy.test.mjs` 通过，证明 `omnimux-social` 在 `--dev` 同步时产出并物化 `lib/client.js`，而在 `--prod` 同步时保持严格过滤。

- `app/scripts/plugin-tiers.test.mjs` :: `reads the shipped config with the expected tiers`
  原断言：`devOnlyPlugins()` 严格等于 `['omnimux-pibrowse', 'omnimux-tiktok-selection']` 两项。
  必须改的理由：阶段一在 `app/config/plugin-tiers.json` 的 `alpha` 档位新增 `omnimux-social`，Dev 专属清单随档位配置真源新增第三项 `omnimux-social`。
  新期望证据：`node --test app/scripts/plugin-tiers.test.mjs` 10/10 全绿，断言 `tiers.alpha.includes('omnimux-social')` 与 `devOnlyPlugins()` 等于 `['omnimux-pibrowse', 'omnimux-social', 'omnimux-tiktok-selection']`。

- `plugins/plugins/omnimux-market/src/client/plugins-column.e2e.test.js` :: `Chromium E2E：PluginsColumnTab 真实渲染在亮/暗双主题、宽/窄视口、四档徽标、骨架与错误重试态均合规`
  原断言：开发态目录卡片数量 `metrics.devIds.length` 硬编码等于 `16`。
  必须改的理由：阶段一在内置插件目录 `OMNIMUX_PLUGINS_CATALOG` 新增第 17 个内置 Alpha 插件 `omnimux-social`，测试实际加载的是真实目录 `OMNIMUX_PLUGINS_CATALOG`。
  新期望证据：`corepack pnpm --filter omnimux-market test` 通过，开发态视图卡片数与 `OMNIMUX_PLUGINS_CATALOG.length`（17）严格一致。

- `plugins/plugins/omnimux-market/src/client/ux-overhaul-market.test.js` :: `M-03b: SkillPlaza drives PluginsColumnTab from api(installedPlugins) and recovers via Retry button`
  原断言：`PluginsColumnTab` 渲染卡片数量硬编码等于 `16`。
  必须改的理由：该用例向模拟 `installedPlugins` 接口传入真实 `OMNIMUX_PLUGINS_CATALOG`，新增 `omnimux-social` 后真实渲染卡片数为 17。
  新期望证据：`corepack pnpm --filter omnimux-market test` 通过，`M-03b` 断言渲染卡片数等于 `OMNIMUX_PLUGINS_CATALOG.length`。
