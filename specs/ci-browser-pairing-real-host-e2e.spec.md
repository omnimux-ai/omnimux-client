# 让 `omnimux-browser` 真浏览器配对 E2E 兼容 Linux 并接入必跑 CI 门禁

关联工单：[#1485](https://github.com/omnimux-ai/omnimux-client/issues/1485)

## 假设

1. 将 `pairing-real-host.e2e.spec.ts` 中硬编码的 macOS Playwright 路径抽离为跨平台 `chromium-runtime.ts`，支持 `OMNIMUX_E2E_CHROME_PATH` / `CHROME_PATH` 显式覆盖、`playwright-core` 原生 `executablePath()` 优先，以及 Linux/macOS/Windows 的 Chrome for Testing 缓存目录扫描（显式排除屏蔽 `--load-extension` 的正式版系统 Chrome），即可在 GitHub Actions `ubuntu-latest` 上直接加载未打包 MV3 扩展跑通真宿主配对链路。
2. 在严格模式（`CI=true`/`CI=1` 或 `OMNIMUX_REQUIRE_BROWSER_E2E=true`/`1`）下，只要缺失 `playwright-core`、Chrome for Testing 二进制（含损坏的显式覆盖路径）或 `extension/dist/manifest.json`，必须在顶层立即抛出错误并退出非零，消除此前 `describe.skipIf(!runnable)` 在缺环境时静默跳过的假绿风险。
3. 在 `.github/workflows/quality-gate.yml` 的 `plugin-tests`（`matrix.shard == 'rest'`，已为必需检查 `Static L0 QA & Tests` 上游）接入 `playwright-core install --no-shell chromium`、按 `playwright-core` 版本缓存 `~/.cache/ms-playwright`、系统依赖安装与 `--config.verify-deps-before-run=false` 的 `test:e2e:pairing` 执行（防止 `CI=true` 触发全工作区 `prepare` 重装构建），即可在不额外新建 required check 的前提下拦住跨站拦截、登录态 Cookie 与扩展建连回归。

## 证伪方式

1. 单元测试与元门禁覆盖 Linux (`chrome-linux64` / `chrome-linux-arm64` / `chrome-linux`)、macOS、Windows 缓存解析、`PLAYWRIGHT_BROWSERS_PATH`、损坏显式路径不回退、排除 `/usr/bin/google-chrome`、严格模式缺失任一前提抛错、Linux 沙箱参数注入及 `quality-gate.yml` `rest` 分片接入校验。
2. 负向验证：分别在 `OMNIMUX_REQUIRE_BROWSER_E2E=1` 与 `CI=true` 下传入不存在的 `OMNIMUX_E2E_CHROME_PATH`，必须退出码非零并输出 `strict fail-closed` 错误；若仍 skip 或退出 0 即证伪。
3. 撤回证伪：临时关闭 `chromium-runtime.ts` 中 `isStrictE2EEnvironment(env)` 抛错分支重跑 `chromium-runtime.spec.ts`，确认断言失败；恢复后重跑全绿。
4. 真实 Linux CI 验证：在 PR 的 GitHub Actions `Plugin tests (rest)` 日志中确认 `Browser extension real-host pairing E2E` 实际执行全部 3 条用例并通过（零 skip），5 项必需检查全绿。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security
- 决策边界：在不放宽任何配对安全边界（跨站 `403`、未登录 `401`、`SameSite=Strict` Cookie）且不新增阻塞分支保护上下文的前提下，补齐 `omnimux-browser` 真实 Chromium 加载 MV3 扩展配对 E2E 在 Linux CI 的必跑覆盖与 fail-closed 环境校验；可量化验收指标为：严格模式缺环境拦截率 100%、`ubuntu-latest` 实际执行 3/3 通过且零 skip。

### 对标 1：microsoft/playwright（Chrome for Testing 跨平台布局与 `--no-shell` 安装）

- 来源：microsoft/playwright（本仓已锁定依赖 `playwright-core@1.65.1`）
- 固定版本：`playwright-core@1.65.1`（`browsers.json` Chromium revision `1255`，核查日期：2026-12-30）
- 证据引用：`plugins/plugins/omnimux-browser/node_modules/playwright-core/browsers.json`、`plugins/plugins/omnimux-browser/node_modules/playwright-core/lib/coreBundle.js#L34524-L34537`、`playwright-core install --help`（`--no-shell`）
- 证据等级：source-read
- 许可证核验：Apache-2.0（仅按其公开 CLI 与目录布局契约调用，未复制第三方源码）
- 借鉴点：优先读取 `playwright-core.chromium.executablePath()`，缓存扫描覆盖 `chrome-linux64` / `chrome-linux-arm64` / `chrome-linux` / `chrome-mac-*` / `chrome-win*`，CI 仅安装 `--no-shell chromium` 并在 Linux 注入 `--no-sandbox`、`--disable-setuid-sandbox`、`--disable-dev-shm-usage`。
- 不采用及原因：不下载体积更大的 `firefox` / `webkit` 或不支持 MV3 扩展的 `headless-shell`，也不回退到屏蔽 `--load-extension` 的正式版 `/usr/bin/google-chrome`。
- 反面样本或已知限制：Linux 共享 Runner 的用户命名空间限制可能阻止默认沙箱启动，必须配合 `--no-sandbox` 与 `--disable-setuid-sandbox`；OS 共享库不受 `~/.cache/ms-playwright` 缓存覆盖，缓存命中后仍需执行 `install-deps chromium`。

### 对标 2：omnimux-client 现有 CI 与扩展 E2E 基准

- 来源：omnimux-ai/omnimux-client（本仓现有门禁实现）
- 固定版本：`62e838152`（核查日期：2026-12-30）
- 证据引用：`.github/workflows/quality-gate.yml#L439`、`.github/workflows/quality-gate.yml#L536-L542`、`plugins/scripts/run-workspace-tests.mjs#L48-L54`、`plugins/scripts/lib/extension-e2e.mjs#L45-L47`
- 证据等级：source-read
- 许可证核验：AGPL-3.0 / MIT（仓内既有源码，本任务原创增量更新）
- 借鉴点：将真浏览器配对 E2E 挂载到既有 `plugin-tests (rest)` 分片，复用 `actions/cache@0057852bfaa89a56745cba8c7296529d2fc39830` 与 `--config.verify-deps-before-run=false`，不增加额外 required check 上下文。
- 不采用及原因：不在默认 `vitest.config.ts` 中无条件混入全部 8 份 `tests/e2e/`（其中多份涉及外部社媒 DOM 与历史桩），而是精准把真实宿主配对核心链路纳入必跑门禁。
- 反面样本或已知限制：`CI=true` 下调用 `pnpm` 若遗漏 `--config.verify-deps-before-run=false` 会触发全工作区 `prepare` 重装构建导致严重拖慢甚至超时；现有 `extension-e2e.mjs` 同样只覆盖 macOS 缓存路径且依赖 `CHROME_PATH`。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅靠文档提示手动跑 `test:e2e`） | 零 CI 改动成本 | 上游 DSH 鉴权或扩展通信回归仍不会被 PR 拦截 | 跨站 `403` / 未登录 `401` 再次漏入 `main` | 放弃 |
| 方案 B（新建独立 GitHub workflow 并新增分支保护 required check） | 独立展示更醒目 | 需额外修改分支保护规则并重复执行 checkout/install/build | 与 `quality-gate.yml` 路径分片规则漂移 | 放弃 |
| 方案 C（推荐方案：跨平台 `chromium-runtime.ts` + 严格模式 fail-closed + 挂载 `quality-gate.yml` `rest` 分片） | 复用既有安装构建与 `Static L0 QA & Tests` 聚合门禁，缓存后仅增十几秒至半分钟，缺环境必报错 | 需同步维护 `playwright-core` 缓存键与 Linux 系统依赖安装 | 若 GitHub Runner 更改用户命名空间限制，依赖 `--no-sandbox` 与日志排查 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若 `ubuntu-latest` 上 Chrome for Testing 无法加载 MV3 扩展或 `SameSite=Strict` 跳转，或 `CI=true` / `OMNIMUX_REQUIRE_BROWSER_E2E=1` 在缺环境时仍返回 skip 或退出 0，即说明方案失效需重议。
- 最小实验：先通过 `chromium-runtime.spec.ts`、负向 `OMNIMUX_E2E_CHROME_PATH` 阻断检查与撤回证伪，再在 PR 的真实 `ubuntu-latest` `Plugin tests (rest)` job 验证 3/3 实测通过。
- 原创与许可证声明：全部新增代码与文档均为原创实现，未复制第三方源码；延续仓库既有许可声明。

## 回归验证

### 跨平台浏览器解析、严格模式 fail-closed 与 CI `rest` 分片接入

- 输入范围：覆盖 Linux (`chrome-linux64` / `chrome-linux-arm64` / `chrome-linux`)、macOS、Windows 缓存路径，`PLAYWRIGHT_BROWSERS_PATH`，`OMNIMUX_E2E_CHROME_PATH` 有效与损坏路径，正式版 `/usr/bin/google-chrome` 排除，`CI=true`/`CI=1`/`OMNIMUX_REQUIRE_BROWSER_E2E=1` 下缺失 `playwright-core`/Chromium/`manifest.json`，Linux 与 macOS 启动参数差异，以及 `quality-gate.yml` `plugin-tests (rest)` 与 `package.json` 元门禁核验。
- 性质：严格模式下任一前提缺失必须抛出 `strict fail-closed` 错误并退出非零；显式覆盖路径无效时不静默回退；`quality-gate.yml` `rest` 分片必须安装 `--no-shell chromium`、设置 `OMNIMUX_REQUIRE_BROWSER_E2E: '1'` 并以 `--config.verify-deps-before-run=false` 调用 `test:e2e:pairing`。
- 属性用例：`plugins/plugins/omnimux-browser/tests/chromium-runtime.spec.ts`
- 撤回后失败：将 `plugins/plugins/omnimux-browser/tests/e2e/chromium-runtime.ts` 中的 `if (isStrictE2EEnvironment(env)) {` 改为 `if (false && isStrictE2EEnvironment(env)) {` 后运行 `./node_modules/.bin/vitest run tests/chromium-runtime.spec.ts -t "fails closed in strict mode"`，退出码 `1`，业务断言失败：`AssertionError: expected [Function] to throw an error`。
- 恢复后通过：恢复后同一文件全量运行退出码 `0`（`6 passed (6)`）；负向实测 `OMNIMUX_REQUIRE_BROWSER_E2E=1 OMNIMUX_E2E_CHROME_PATH=/nonexistent/chrome` 与 `CI=true OMNIMUX_E2E_CHROME_PATH=/nonexistent/chrome` 均退出码 `1` 并报 `strict fail-closed`；治理与工作流测试 `49/49` 通过。
