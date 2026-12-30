# AGENTS.md — omnimux-client

本仓是 OmniMux 的**客户端单仓**：桌面壳（`app/`）与产品插件（`plugins/`）一起开发、一起发布。详细流程操作手册见 [交付与工作树 SOP](docs/delivery-and-worktree-sop.md)。

## 公开仓红线

本仓是公开仓，**每个 commit 立即对全世界可见**。

- MUST NOT 提交：生产地址与内部端点、SSH 别名、部署根、凭据与令牌、定价账本、渠道运营脚本、内部证据、私有仓引用或本机绝对路径（含本机 Skill 软链指向的私有目录）。运维物料留在私有仓。
- 发 PR、工单与评论前自问能否对全世界公开；本机路径、用户名、NAS 落点、会话 UUID、进程端口与凭据位置等实值不进公开仓。
- 临时 CLI 与守护脚本须继承完整父环境（必要时显式传 `HOME`/`PATH`/`USER` 与 keyring 变量），cwd 置于 `/tmp` 或仓外目录，避免生成 `.local/` 脏目录。

## 结构与指令体系

```text
app/        Electron 桌面壳；Yarn 4；deepseek-harness 为 submodule（pin 见 PROVENANCE.json）
plugins/    产品插件；仓库根单一 pnpm workspace；含共享包（如 plugins/packages/dsh-ui-kit）
```

- 仓库根是唯一 pnpm workspace 根（单一 `pnpm-lock.yaml`）；`app/` 保持 Yarn 4。禁建嵌套 `plugins/pnpm-workspace.yaml` 或 `plugins/pnpm-lock.yaml`。
- 根 [AGENTS.md](AGENTS.md) 为权威源，子树见 [app/AGENTS.md](app/AGENTS.md) 与 [plugins/AGENTS.md](plugins/AGENTS.md)；各层级 `CLAUDE.md`（[CLAUDE.md](CLAUDE.md)、[app/CLAUDE.md](app/CLAUDE.md)、[plugins/CLAUDE.md](plugins/CLAUDE.md)）仅作入口指针。
- 改源码或评审 PR 前先读 [LESSONS.md](LESSONS.md)（硬限 ≤ 200 行）；跨天命中 `seen ≥ 3` 规则优先转自动门禁或晋升本文件/[子系统文档](docs/subsystems.md)。
- 根 `.agents/skills/` 仅用于开发协同；随产品分发技能位于 `plugins/plugins/*/skills/` 与 `plugins/plugins/omnimux-market/catalog/skills/`，两者隔离。

## 从需求到方案

编码前按[触发矩阵与调研模板](docs/decision-research-template.md)落盘调研依据或显式豁免，优先对照[研究与决策指引](docs/development-research.md)与[领域对标索引](docs/benchmarks.yaml)。协调 Agent 核对原始证据并将已确认结果转为可观察验收项；仅当变更目标、范围、验收标准或需额外授权时请用户拍板。

## 硬约束

1. **工作树隔离**：产品改动在 `<repo>/.worktrees/<task>` 完成，主检出 `main` 保持干净，经 PR 合入；禁止直推或强推 `main`，禁止推送官方 DSH 上游。
2. **前端演示先行**：桌面和插件 UI 改动在产品代码前交付可交互 HTML 演示并自检修正；用户指定设计约束与人工评审点仍有效。
3. **视觉与设计系统单一真源**：统一遵循 [DESIGN.md](DESIGN.md)（v3.0），消费 `plugins/packages/dsh-ui-kit`（[README](plugins/packages/dsh-ui-kit/README.md)）与宿主 `--dsw-alias-*` / `--dsw-specific-*` Token；禁裸色 Hex/rgba、臆造 Token 或夸张文案。
4. **UI 交互与反馈契约**：瞬态结果走 Toast/浮层，不造成布局跳动；慢内容保留几何占位并给出可恢复错误态（已知失败禁无限 loading），非模态筛选下拉不加多余确认弹窗；检查须覆盖亮/暗双主题、打开态浮层与窄屏。遵循 Show, Don't Tell（控件/画面已直观体现时禁冗余播报，禁为测试塞 UI 文案）；Toast 仅用于失败/阻断错误、需人工补救异常、或无视觉变化回执。
5. **契约单一真源与双面同源交付**：以上游真实契约为准，禁自造默认值、伪造就绪态或静默回退，缺失/未识别须显式降级或报错。插件凡属业务读取、编辑或动作能力（非纯视图 `UI-Only`），UI/HTTP 与 `ctx.tools` 必须共享同一领域 Store/Service 同 PR 成对交付（破坏性操作带显式确认守卫），严禁仅暴露 HTTP 路由而缺位工具；新增或变更垂直工具须归入按需领域白名单（`domains.js` / `expert-tool-domains.ts`）、优先动作聚合与列表摘要瘦身控上下文预算，并同 PR 更新[插件工具契约清单](plugins/docs/contracts/plugin-agent-tools-inventory.md)与[路由对齐台账](plugins/docs/contracts/plugin-route-tool-parity.json)。
6. **i18n 与子模块**：i18n 走脚本不手改 JSON；密钥不入日志；`app/deepseek-harness` pin 改动须同步更新 `PROVENANCE.json`。
7. **文档随改动复核**：改变结构、工具契约、构建脚本或发布边界时同步更新受影响文档；区分「当前已实现」与「规划中」。
8. **运行时回归与异步交接**：入口/契约回归挂接真实宿主包与加载顺序，禁宽松假桩；异步交接带作用域、代际取消与可验证回执，重启恢复隔离已停止或已替代上下文，Host 主线程严禁同步文件 I/O。
9. **依赖源与发布载荷守卫**：禁提交 `.npmrc`，锁文件仅允许官方 npm registry（[锁文件源门禁](scripts/verify-lockfile-registry.mjs)）；发布包须通过[发布前置自检](plugins/scripts/release-check.mjs)与[隔离解包冒烟](plugins/scripts/release-smoke.mjs)。
10. **二进制媒体零新增**：验收截图与新增媒体不进 Git（[媒体零新增门禁](plugins/scripts/verify-tracked-media.mjs)），改用 PR 附件或官方 R2 CDN（[静态资源上传脚本](app/scripts/upload-market-assets.mjs) `--immutable`）。

## 验证（按改动边界选最小集）

| 改动边界 | 最小必跑本地验证 |
|---|---|
| 仅文档、指令或注释 | `git diff --check`、链接/命令核对与适用文档检查（禁为此重装依赖或构建） |
| `plugins/` 业务与 UI | `corepack pnpm --dir plugins run build:all` + 受影响单测/门禁（UI 加浏览器验证） |
| 工作区元数据 | `corepack pnpm --dir plugins run build:all` + `node scripts/workspace-check.mjs --check`（根 `bundle.lock.json` 已退役） |
| `app/` 类型与壳代码 | `cd app && corepack yarn typecheck` + 受影响桌面单测 |
| `app/` 打包/发版 | `cd app && corepack yarn workspace dsh-desktop-next dist:mac`（前置按 [app/AGENTS.md](app/AGENTS.md)） |

- 推前执行 `corepack pnpm prepush:check` 拦截元数据、旧测试声明、一坑一测试、静默吞错、媒体增量与静态边界问题。
- 禁因前序大任务惯性超配本地打包（`dist:mac`）或无关全量桌面套件。

### 一坑一测试

`fix` 类改动修改产品源码或运行脚本时，逐缺陷提交[回归验证记录](docs/fix-regression-evidence.md)（[门禁](plugins/scripts/verify-fix-regression-test.mjs)），说明输入范围、属性、撤回/恢复验证与兄弟路径排查；无可行自动回归时在已提交 `specs/*.md` 写 `## 无回归测试声明`（≥ 20 字）或提交正文写 `No-Regression-Test: <原因>`。

<a name="release-preflight"></a>

### 发布链路预演

打包或分发变更须在无依赖、无凭据干净环境按目标平台构建与生成本地索引，逐项核对包名与版本。详规见 [交付与工作树 SOP · 发布链路预演细则](docs/delivery-and-worktree-sop.md#发布链路预演细则)。

<a name="desktop-ac"></a>

### 合并前实测必验桌面交互

必验桌面交互须在合并前于隔离 Dev 逐项通过并记录构建指纹（[桌面验收证据](app/docs/desktop-acceptance.md)）；启动正式包前须清 `ELECTRON_RUN_AS_NODE` 与 Dev `DSH_HOME`。详规见 [交付与工作树 SOP](docs/delivery-and-worktree-sop.md#必验桌面交互与正式包启动细则)。

## 合并与复核

1. **合并前验收**：在隔离环境从用户入口验到可观察终态，核对状态、可见结果、几何命中与连续操作序列；失败项先修后合。
2. **自动合并**：验收通过且未限定“仅本地/只开 PR”时，直接推分支 → 开 PR → 独立评审留痕 → 等待必需检查并入队合并 → 合后 Dev 同步复核 → 清理工作树，禁二次请示。入队口径与 `pr-wait.mjs` 细则见 [SOP](docs/delivery-and-worktree-sop.md#自动合并与入队口径)。
3. **合并后复核**：记录合入提交并快进本地 `main`；涉及已安装插件须带 `--wait` 完成隔离 Dev 物化与运行态复核（[Dev 同步命令](plugins/README.md#本地开发与交付)）。遇主检出脏改动运行 `rescue-primary` 分流（见 [SOP](docs/delivery-and-worktree-sop.md#共享-dev-锁排队与主检出脏改动疏通)）。
4. **失败与收尾**：可修复问题由 Agent 定位修复并复测；压缩合并清理前须完成树等价核对，禁 `git branch -D`（见 [SOP](docs/delivery-and-worktree-sop.md#压缩合并树等价核对与工作树清理)）。

## 交付、证据分级与发布授权

- **证据分级报告**：分别标明 ① CI/静态门禁、② 本机构建与单测、③ Worktree 真实浏览器/Dev 运行态验证、④ 真实模型/网关调用、⑤ 人工视觉验收；离线/mock 不冒充真实模型或 E2E。`⑤` 仅作状态汇报，默认不阻塞自动合并。
- **正式发布另行授权**：公开 tag、GitHub Release、npm 发布、R2 分发同步及 `--prod` 须取得明确授权，仅基于 `main` 已审查提交或受保护 `release/v<version>` 构建（发版期间禁冻结 `main`）。桌面与插件同步入口见 [app/AGENTS.md](app/AGENTS.md) 与 [plugins/AGENTS.md](plugins/AGENTS.md)。
