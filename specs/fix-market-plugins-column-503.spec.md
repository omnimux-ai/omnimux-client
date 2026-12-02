# Issue #503：插件专栏运行态真源驱动与单一清单治理

## 背景与研究依据

1. **当前故障证据**：[plugins-column.js](../plugins/plugins/omnimux-market/src/client/plugins-column.js) 静态维护了 18 个插件条目，其中包含 5 个仓内及安装包均不存在的插件（`omnimux-studio`、`omnimux-video-preview`、`omnimux-intercept`、`omnimux-device`、`omnimux-apps`），且非锁定条目全部渲染绿色「已内置 / Built-in」徽标；同时 4 个 `beta` 插件被标成正式内置，且与仓库现有 16 插件（含新增 `omnimux-bots` 与 Dev 专属 `omnimux-pibrowse`、`omnimux-tiktok-selection`）发生漂移。
2. **真源与约束依据**：
   - 分级真源：[plugin-tiers.json](../app/config/plugin-tiers.json) 定义 9 个 `preview`（随桌面预装）、5 个 `beta` 与 2 个 `alpha`（仅本地 Dev 可用，正式版严禁露出或预装）。
   - 宿主契约与路径：[profiles.ts](../app/dsh-desktop-next/src/profiles.ts) 对品牌新装使用 `profiles/desktop`、旧版及 Dev 使用 `profiles/omnimux`，且 `omnimux-browser` 与 `omnimux-viewer` 通过 `dsh.profile.bundles` 挂载而非 `dependencies`。
   - 通道安全：对照 [release-channel.js](../plugins/packages/dsh-ui-kit/src/release-channel.js) 执行 fail-closed 通道判定，任何缺失、损坏或 `production` 信号均落回 `production`。
   - 模块职责与状态分离（参考 `BeefTV` 请求、页面与错误隔离边界）：客户端目录展示组件保持纯展示无副作用，数据拉取由外层 `SkillPlaza` 状态承载，HTTP 路由使用 `node:fs/promises` 异步文件读取（避免阻塞 Host 主线程）。

## 设计方案

### 1. 共享单一目录（16 个仓内真实插件）

新建标准 ESM 模块 `plugins/plugins/omnimux-market/src/builtin-plugins-catalog.js`，供 Host 与 Client 共同导入并作为唯一合法一等插件白名单：

- **内容创作（`content-creation`）**：`omnimux-inspiration`（`preview`）、`omnimux-assets`（`preview`）、`omnimux-products`（`preview`）
- **视频媒体（`video-visuals`）**：`omnimux-clip`（`preview`）、`omnimux-viewer`（`preview`）、`omnimux-video`（`beta`）
- **社媒运营（`social-marketing`）**：`omnimux-publish`（`beta`）、`omnimux-accounts`（`beta`）、`omnimux-analytics`（`beta`）、`omnimux-tiktok-selection`（`alpha`）
- **系统能力（`agents-automation`）**：`omnimux-workflow`（`preview`）、`omnimux-browser`（`preview`）、`omnimux-bots`（`beta`）、`omnimux-pibrowse`（`alpha`）、`omnimux`（`preview`，`isProtected: true`）、`omnimux-market`（`preview`，`isProtected: true`）

同步删除 5 个不存在插件的目录项与 `renderPluginIconSvg` 中对应 5 条孤立 `case` 分支（`studio`、`video-preview`、`intercept`、`device`、`apps`），新增 `bots`、`pibrowse`、`tiktok-selection` 极简矢量图标。

### 2. Host 异步已装插件读取接口（`installedPlugins`）

- 新增 `POST /omnimux-market` 只读方法 `installedPlugins`（受既有 `/omnimux-market` 鉴权守卫保护）。
- `host.ts` 向 `local-api.ts` 注册活跃 Profile 上下文提供器（优先读 `ctx.profileContext.dir`，其次 `cordis.root` `baseUrl`、`DSH_PROFILE_DIR`、`OMNIMUX_PLUGIN_PROFILE`、`DSH_DESKTOP_DEFAULT_PROFILE`、`pkgRoot` 相邻 Profile，最后异步检查 `profiles/omnimux/package.json`，缺失时落 `profiles/desktop`）。
- Host 使用异步 I/O 读取活跃 Profile `package.json`，合并 `dsh.profile.bundles` 与 `dependencies` 键名作为已安装集合，按 `OMNIMUX_PLUGINS_CATALOG` 白名单投影，并在 `releaseChannel === 'production'` 时 fail-closed 过滤所有 `alpha` 条目。返回 `{ ok: true, releaseChannel, profileName, items }`；文件缺失或损坏返回 HTTP 500 显式错误，绝不伪造回退卡片。

### 3. 四档诚实状态徽标与页面交互

- `isProtected`（`omnimux`、`omnimux-market`）：`.sh-tag.blue`，`核心内置` / `Core`
- `tier === 'preview'`：`.sh-tag.green`，`已内置` / `Built-in`
- `tier === 'beta'`：`.sh-tag.orange`，`内测版` / `Beta`
- `tier === 'alpha'`（仅 Dev 通道可见）：`.sh-tag`，`本地研发` / `Dev Only`
- 挂载期显示双列骨架占位；请求失败显示 `role="alert"` 可恢复错误态与「重试」按钮；无匹配结果展示空态提示；独立无运行态上下文调用 `PluginsColumnTab` 默认渲染 9 个 `preview` 真实官方插件。

## 验收标准

- **AC-1**：`OMNIMUX_PLUGINS_CATALOG` 与 `app/config/plugin-tiers.json` 的 `preview + beta + alpha`（共 16 项）逐一完全一致，0 个 `retired`、0 个基础设施包、0 个不存在幽灵插件。
- **AC-2**：`installedPlugins` 在正式版（`profiles/desktop`，无 `development` 标记）返回 9 个 `preview` 插件；即使配置里误写入 `alpha` 包名，`production` 通道也严格剔除。
- **AC-3**：`installedPlugins` 在 Dev 环境（`profiles/omnimux` + `development` 标记）能识别仅位于 `bundles` 的 `omnimux-browser`/`omnimux-viewer` 与仅按需选装的 `beta`/`alpha` 插件，剔除支持包与三方传递依赖。
- **AC-4**：配置文件缺失、损坏或请求未授权时，`installedPlugins` 返回显式错误（401/503 或 500），客户端渲染错误态与「重试」按钮，不展示虚假「已内置」卡片。
- **AC-5**：前端演示与真实 DOM 探针在亮/暗双主题、宽屏双列（1280px）与窄屏单列（720px）下均无横向溢出，全部文案无中点分隔符。
- **AC-6**：构建门禁、单测（`omnimux-market` 与 `retire-forms-social-harvest.e2e.test.js`）、`bundle.lock.json` 与 `workspace-check` 全量通过。

## 证伪方式

向 `OMNIMUX_PLUGINS_CATALOG` 临时插回 1 个幽灵插件（`omnimux-studio`）后运行 `builtin-plugins-alignment.test.js`，断言必须明确失败并指出幽灵 ID 与 `plugin-tiers.json` 的偏差；移除后恢复全绿。

## 旧标准变更

- `plugins/plugins/omnimux-market/src/client/ux-overhaul-market.test.js` :: `M-03: PluginsColumnTab removes fake localStorage switches and uses honest 4-char categories`
  原断言静态目录默认同时包含全部分类（含「社媒运营」）与仅两类徽标。由于「社媒运营」下 `omnimux-intercept` 属仓内不存在的幽灵插件、`omnimux-publish` / `omnimux-accounts` / `omnimux-analytics` 属 `beta` 档、仅剩其余 `preview` 项分布于 `内容创作` / `视频媒体` / `系统能力` 3 组，无运行态默认只渲染真实正式内置 `preview`（3 组），并在传入含 `beta`/`alpha` 的运行态 `installedPlugins` 时断言完整 4 组与全部 4 种诚实徽标（`核心内置` / `已内置` / `内测版` / `本地研发`）。
