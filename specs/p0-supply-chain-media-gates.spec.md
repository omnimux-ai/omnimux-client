# 三项 P0 工程门禁：锁文件官方源、Tarball 载荷冒烟与二进制媒体零新增

关联工单：[#1042](https://github.com/omnimux-ai/omnimux-client/issues/1042)

## 假设

如果把仓库的供应链依赖源校验、npm 包真实 tarball 载荷审计与解包语法冒烟、以及 Git 二进制媒体零新增增量门禁固化到 CI 与共享脚本，并在现有的 R2 资产上传脚本上补齐不可变内容哈希命名与公网回读校验，就能在不误伤存量媒体和离线桌面构建的前提下，确定性地拦截 `.npmrc`/镜像源污染、发布包缓存或密钥泄漏以及 PR 验收截图膨胀。

## 证伪方式

1. 为三项门禁编写双向证伪测试：向临时仓库写入 `.npmrc`、非官方 `tarball:`/`resolution:`、含 `.esbuild-cache`/`.env.production`/真实形态凭据/语法损坏入口的 tarball、以及 `docs/evidence/` 新增截图或超上限白名单资产，验证对应门禁均返回非零退出码且不回显密钥明文；
2. 针对当前 `omnimux-client` 主干全仓实测 `verify-lockfile-registry.mjs`、`workspace-check.mjs --check`、`release-smoke.mjs --all`（全部 11 个可发布包）、`verify-tracked-media.mjs --diff` 与 `upload-market-assets.test.mjs`，若任一合法存量资产或已有插件包发生误报失败，则证明规则边界需要回退或调整。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：workflow
- 决策边界：补齐 `omnimux-client` 在 npm 锁文件官方源、真实 tarball 打包解包冒烟和 Git 二进制媒体增量管控上的三项 P0 确定性门禁，同时保留 `app/vendor/*.tgz`、`dsh-ui-kit`（MIT + `NOTICE`）、存量历史截图、既有 `omnimux-market` CDN 路由映射以及不重写公开仓 Git 历史的约束。

### 对标 1：PopostAI/popost

- 来源：PopostAI/popost
- 固定版本：19084d4cbdc15990e38b21531cfdbf4cca509460
- 证据引用：`https://github.com/PopostAI/popost/blob/19084d4cbdc15990e38b21531cfdbf4cca509460/.github/workflows/ci.yml` 与 `https://github.com/PopostAI/popost/blob/19084d4cbdc15990e38b21531cfdbf4cca509460/scripts/release/check-skill-package.mjs`、`scripts/release/smoke-install.mjs`、`AGENTS.md`
- 证据等级：source-read
- 许可证核验：Apache-2.0 附加条款（`LICENSE`）；仅吸收工程实践与边界设计，全部脚本在本仓独立原创实现，未复制任何源码或资产
- 借鉴点：在 CI 中禁止提交 `.npmrc` 并强制锁文件仅从 `https://registry.npmjs.org/` 解析；基于 `npm pack --dry-run --json` 校验真实 tarball 文件清单与文本密钥扫描；在临时隔离目录实打包解包验证运行产物；用不可变 SHA-256 内容哈希文件名配合公网回读校验托管展示媒体。
- 不采用及原因：不照搬其全仓重写 Git 历史清理旧二进制（公开仓多分支与 tag 下破坏性过高），不照搬其写死 4 个例外文件的做法（本仓为 Electron 桌面端 + 离线插件运行时，需分类白名单 + 单文件体积上限），不将媒体禁入规则仅停留在 `AGENTS.md` 手工自查（本仓直接接入 `quality-gate.yml` 增量棘轮）。
- 反面样本或已知限制：Popost 曾因历史提交大体积字库与 330 MB 预览图被迫两次清理仓库历史，且其图片自查命令未接入 `ci.yml` 自动化拦截，在多 Agent 并行提交下容易回流。

### 对标 2：sindresorhus/np

- 来源：sindresorhus/np
- 固定版本：5ca53e9a04158b2fa544fb9523ecb7e6b2db7ddc
- 证据引用：`https://github.com/sindresorhus/np/blob/5ca53e9a04158b2fa544fb9523ecb7e6b2db7ddc/source/prerequisite-tasks.js` 与 `source/npm/util.js`
- 证据等级：source-read
- 许可证核验：MIT（`package.json`）；仅参考发布前置门禁职责拆分与 OIDC / dry-run 思路，未复制任何代码或新增依赖
- 借鉴点：在真实发布前执行独立的只读前置条件校验，并在支持 OIDC Trusted Publishing 的环境中跳过互动式本地凭据检查而聚焦于 registry 连通性与包内容契约。
- 不采用及原因：不引入完整交互式 CLI 工具替代仓库现有 `publish.yml` + `release-check.mjs`（本仓为单仓多插件 OIDC Trusted Publishing 矩阵，已有 `verify-publish-source.mjs` 与 `plugin-tiers.json` 分层管控）。
- 反面样本或已知限制：`np` 主要面向单包或常规发布者的交互式发布流程，不自带多插件 monorepo 的跨包产物完整性与隔离 `tar` 解包语法检查。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：仅补文档规范与手工命令） | 零代码变更 | 多 Agent 并行开发下依赖自觉自查，`docs/evidence` 已在近 30 天新增 243 个媒体文件且本地 `.esbuild-cache` 可能混入 tarball | 未运行手工命令或并发分支漏检时仍会带入 `.npmrc`、镜像源或多余媒体 | 放弃 |
| 方案 B（推荐方案：增量棘轮门禁 + `release-check` 载荷审计 + `release-smoke` 隔离解包 + `upload-market-assets --immutable`） | 三项 P0 全部在 CI 与本地脚本自动化强制闭环，零误伤存量历史文件与离线运行资产 | 需同步登记 `governance-manifest.json` 并在 CI 对构建后 11 个可发布包执行隔离打包解包 | 若未来 `src/` 型插件剥离测试文件到发布包外，或新增合法三方字体/图片目录，需对应更新白名单规则 | 采用 |

### 证伪条件与最小验证

- 推翻条件：若在全量可发布包上运行 `release-smoke.mjs --all` 出现无法通过白名单/精确正则修正的合法包阻断，或 `verify-lockfile-registry.mjs` / `verify-tracked-media.mjs` 在干净主干或纯代码 PR 上发生存量误报，则需修正规则范围后重新评审。
- 最小实验：在隔离 worktree 内先对主干真实 `pnpm-lock.yaml`（含 `deprecated` 外链）和 `app/yarn.lock`、全部 11 个可发布插件的真实 `npm pack` 产物及临时 Git 仓正反用例实测通过。
- 原创与许可证声明：全部新增门禁脚本与测试用例均为本仓原创实现（零外部新增 npm 依赖），未复制第三方源码或视觉资产。

## 旧标准变更

- `plugins/scripts/release-check.test.mjs` :: `parseArguments defaults to plugins/plugins/omnimux and accepts a package name or a path`
- `plugins/scripts/release-check.test.mjs` :: `parseArguments supports --all and --list for the whole release set`
- `plugins/scripts/release-check.test.mjs` :: `parseArguments and listPublishablePackages support shared dsh-ui-kit package`
- `plugins/scripts/release-check.test.mjs` :: `runReleaseCheck passes when the tree is clean, metadata matches and the version is unpublished`

原断言检验 `parseArguments` 仅返回 `{ mode, packageDir, allowPublished, json }`，并检验 `runReleaseCheck` 通过列表仅为 `['tree', 'manifest', 'source', 'npm', 'actionlint']`。本次 P0-2 为 `release-check.mjs` 新增 `--require-built` 参数（返回结构新增布尔字段 `requireBuilt`）以及强制执行真实 `npm pack --dry-run --json` 载荷审计步骤（`id: 'pack'`），属于严格扩充校验而非放松标准，因此同步更新上述 4 条既有断言以匹配扩展后的契约与新增 `--require-built` 用例。

