# AGENTS.md — omnimux-client

本仓是 OmniMux 的**客户端单仓**：桌面壳（`app/`）与产品插件（`plugins/`）一起开发、一起发布。

## 公开仓红线

本仓是公开仓，**每个 commit 立即对全世界可见**。

- MUST NOT 提交：生产地址与内部端点、SSH 别名、部署根、凭据与令牌、定价账本、渠道运营脚本、内部证据、私有仓引用或本机绝对路径（含本机 Skill 软链指向的私有目录）。
- 运维与部署物料属于私有仓，不进本仓；需要时在 PR 里写明依赖，不要搬过来。
- 提交或发布公开 PR、工单及评论前自问：这条信息能不能给全世界看？公开验收记录保留可核查的技术证据，本机路径与用户名、NAS 落点、会话 UUID、进程端口及账号或凭据位置等运维实值留在私有记录，公开处用核验项目、数量与结果代替。
- 监视/守护脚本与临时 CLI 不在仓根运行：子进程环境须继承完整父环境（`{...process.env}` / `os.environ.copy()`）后再覆盖需要的键，必须裁剪时显式给出 `HOME`、`PATH`、`USER` 与 keyring 相关变量（macOS 上 `gh` 靠 `HOME` 找 keyring）；脚本 cwd 放在 `/tmp` 或仓库外专用目录，否则 CLI 会把状态文件写成仓根 `.local/` 这类未跟踪脏目录。

## 结构与指令体系

```text
app/        Electron 桌面壳；Yarn 4；deepseek-harness 为 submodule（pin 见 PROVENANCE.json）
plugins/    产品插件；仓库根单一 pnpm workspace；含共享包（如 plugins/packages/dsh-ui-kit）
```

- 仓库根是插件工作区的唯一 pnpm workspace 根（单一 `pnpm-lock.yaml`）；`app/` 保持独立的 Yarn 4 工作区。桌面依赖通过 `link:` 指向本仓 `plugins/plugins/*`，插件构建产物是打包输入，因此 CI 与打包前置必须先安装/构建插件。不要再添加嵌套的 `plugins/pnpm-workspace.yaml` 或 `plugins/pnpm-lock.yaml`。
- **指令单一权威源**：本文件为全仓总则权威源；子树规则分别由 [app/AGENTS.md](app/AGENTS.md) 与 [plugins/AGENTS.md](plugins/AGENTS.md) 维护，子树不重复声明根规则。各层级 `CLAUDE.md`（[CLAUDE.md](CLAUDE.md)、[app/CLAUDE.md](app/CLAUDE.md)、[plugins/CLAUDE.md](plugins/CLAUDE.md)）仅作为指向或对齐对应 `AGENTS.md` 的入口；更新规则时改 `AGENTS.md` 并同步验证链接。
- **活跃事故账本**：改动源码或评审 PR 前先读 [LESSONS.md](LESSONS.md)（只留活跃高信号反模式与正反例，硬限 ≤ 200 行）。能写成自动门禁的教训优先转代码守卫并迁出活跃区；无法机检的规则跨天命中 `seen ≥ 3` 后晋升本文件或[子系统文档](docs/subsystems.md)。
- **Skill 边界**：根 `.agents/skills/` 仅用于本仓开发/发版协同，不随客户端或插件安装包分发；随产品分发的技能位于 `plugins/plugins/*/skills/` 与 `plugins/plugins/omnimux-market/catalog/skills/`，两者严格隔离。

## 从需求到方案

用户确认要解决的问题、预期结果和边界后，协调 Agent **先研究案例、数据及其真实性，再选方案**。编码前按[触发矩阵与调研模板](docs/decision-research-template.md)分级落盘调研依据或显式豁免，优先对照[研究与决策指引](docs/development-research.md)与[领域对标索引](docs/benchmarks.yaml)选择参考项目，随任务留下可核查的来源、现状、取舍及验证办法。范围内的技术选型、界面设计、演示评审、实现和修复由 Agent 自主完成，接续下文的合并与复核。

提交方案前由协调 Agent 核对关键结论与原始证据，缺证据就补查或缩小结论。协调 Agent 将已确认的结果转为可观察的验收项，自行补足范围内的边界场景。只有需要改变已确认目标、范围、验收标准，触及额外授权或用户明确保留决定时，才带着具体问题请用户决策。

## 硬约束

1. **工作树隔离**：产品改动在 `<repo>/.worktrees/<task>` 完成，主检出 `main` 保持干净。任务分支通过 PR 合入，禁止直推或强推 `main`，禁止向官方 DSH 上游推送。
2. **前端演示先行**：桌面和插件 UI 改动在产品代码之前交付可直接打开的高保真 HTML 演示，用同一任务呈现修改前后与关键交互。Agent 对照已确认需求和研究证据操作、评审并修正演示，通过后自行实施。范围内设计调整同步更新演示；用户明确指定的设计约束或人工评审点仍然有效。
3. **视觉与设计系统单一真源**：桌面壳与插件 UI 以根目录 [DESIGN.md](DESIGN.md)（v3.0）为视觉契约真源，并统一消费 `plugins/packages/dsh-ui-kit`（[README](plugins/packages/dsh-ui-kit/README.md)）与宿主真实定义的 `--dsw-alias-*` / `--dsw-specific-*` 语义 Token；缺复用角色先扩展共享包再引用。禁止复制调色板、写裸色 Hex/rgba、臆造未定义 Token 或绕过组件库；文案禁写未交付能力与夸张承诺。
4. **UI 交互与反馈契约**：瞬态操作结果（保存、复制、导出、失败提示）走浮层 Toast 或非占位反馈层，不插入正常文档流造成布局跳动；慢内容保留几何占位并给出可恢复错误态（已知失败不留无限 loading）；非模态筛选下拉不加多余确认弹窗。真实界面检查必须覆盖**亮/暗双主题**、**打开态浮层/菜单**与**窄屏布局**。
   - **Show, Don't Tell（禁止冗余状态播报）**：状态切换、自动联动、参数适配、视图切换或画布定位结果已在 UI 控件或画面上直接呈现时，禁止再弹 Toast、Banner 或内联提示条复读（如「清晰度已调整为 480p（原 720p）」「画幅/时长/生成方式已调整为…」「已在画布中定位」）。
   - **禁止为测试加 UI 文案**：自动化测试必须断言控件真实状态、值或 DOM，不得为了方便断言而在用户界面塞状态回执文案。
   - **Toast / 提示条唯一适用范围**：仅限 ① 失败或阻断性错误；② 需要用户介入补救的异常（如原线路已下线需重选、自备渠道失效需切换扣费源）；③ 界面本身无直观视觉变化的回执（如复制到剪贴板）。
5. **契约单一真源与工具面同源**：网关目录/模型/品牌与宿主运行时服务/状态均以上游真实契约为唯一真源，客户端不得自造默认值、推导命名、伪造就绪态或静默回退，缺失/未识别须显式降级或报错。新增或调整核心能力时，UI（HTTP/IPC）与 Agent 工具面（`ctx.tools`）须共享同一领域 Store/Service 与版本/校验/冲突语义（破坏性操作带显式确认守卫），并同 PR 更新[插件工具契约清单](plugins/docs/contracts/plugin-agent-tools-inventory.md)与说明。
6. **i18n 与子模块**：i18n 走脚本，不手改多语言 JSON；密钥不入库、不入日志、不入群。子模块 `app/deepseek-harness` 的 pin 改动必须同时更新 `PROVENANCE.json`，并在 PR 里说明升级原因。
7. **文档随改动复核**：凡改变结构、工具契约、构建脚本或发布边界的 PR，必须同步核查并更新受影响的 `README.md`、`app/docs/`、`plugins/docs/contracts/` 或 `specs/`；文档严格区分「当前已实现」与「规划中」。涉及试点子系统时，改前从[子系统索引](docs/subsystems.md)定位主文档与源码。开 PR 前核对行为并记录文档影响。独立评审 Agent 对照实际改动、文档和证据，协调 Agent 核对当前提交的通过结果后入队。
8. **运行时回归与异步交接边界**：插件入口与运行时契约回归须挂接真实宿主包、代理或所依赖的运行时（覆盖延迟 `inject` 与真实加载顺序），不得用宽松假桩掩盖契约漂移；跨会话、跨节点及后台委派的异步交接须带作用域、代际取消与可验证回执，重启恢复隔离已停止或已替代上下文，Host 主线程严禁同步文件 I/O。
9. **依赖源与发布载荷守卫**：禁提交 `.npmrc`，`pnpm-lock.yaml`、`app/yarn.lock` 与 `app/.yarnrc.yml` 仅允许官方 npm registry（[锁文件源门禁](scripts/verify-lockfile-registry.mjs)）；npm 发布包须通过 [发布前置自检](plugins/scripts/release-check.mjs) 与 [隔离解包冒烟](plugins/scripts/release-smoke.mjs) 的真实 tarball 载荷、禁入缓存/凭据与入口语法校验。
10. **二进制媒体零新增**：PR 验收截图（`docs/evidence/**`、`plugins/docs/evidence/**`、`ui-demo/**`）与新增展示媒体不得进 Git，改用 PR 评论附件、本地 `.workbuddy/evidence/` 或官方 R2 不可变 CDN（[静态资源上传脚本](app/scripts/upload-market-assets.mjs) `--immutable`），由 [媒体零新增门禁](plugins/scripts/verify-tracked-media.mjs) 在暂存区与 CI 增量拦截。

## 验证（按改动边界选最小集）

仅当 `package.json` / 锁文件变化或本地依赖缺失/损坏时才重装依赖；否则复用现有安装。

| 改动边界 | 最小必跑本地验证 |
|---|---|
| 仅开发文档、仓库指令或注释，无运行行为变化 | 跑 `git diff --check`，核对改动链接、命令和指令入口，运行子树已有的适用文档检查。产品端到端记为“不适用”，禁止为此重装依赖或跑构建/打包。 |
| `plugins/` 业务与 UI | 根目录 `corepack pnpm --dir plugins run build:all` + 受影响插件单测 / `plugins` 门禁（UI 改动加跑对应阶段/视口浏览器验证） |
| 工作区元数据 | 改动插件源码或构建产物后，推分支前先跑 `corepack pnpm --dir plugins run build:all`、`node scripts/bundle-lock.mjs` 与 `node scripts/workspace-check.mjs --check`。合并或变基后禁止沿用自动合并的锁文件：先 `git checkout origin/main -- bundle.lock.json`，构建后重算再校验。 |
| `app/` 类型与壳代码 | `cd app && corepack yarn typecheck` + 受影响桌面单测 |
| `app/` 打包（仅打包/发版边界） | `cd app && corepack yarn workspace dsh-desktop-next dist:mac`（前置需按 [app/AGENTS.md](app/AGENTS.md) staging） |

报告只写真正跑过的命令与真实输出；CI 负责全量矩阵。

- **推前快速门禁**：推送分支前执行 `corepack pnpm prepush:check`（可按需加 `--strict-research` 或 `--fix-lock`），在本地一次拦截 `bundle.lock.json` 过期、旧测试声明、一坑一测试、静默吞错/媒体增量、文档漂移与静态边界问题，避免首推 CI 失败返工。

- **禁止沿袭同会话前序大任务的验证模板惯性超配**：普通 `plugins/` 或单点 UI 改动只跑对应插件构建/单测/静态门禁、HTML 演示及与改动直接相关的定向浏览器或单条 E2E 验证，不得默认触发本地打包（`dist:mac` / `dist:mac-smoke`）、跨里程碑打包验收套件（如 `run-packaged-bots-acceptance`）或全量无关桌面单测；仅当改动触及打包/发版链路，或工单明确标记「必验桌面交互」且要求 [桌面验收证据](app/docs/desktop-acceptance.md) 回执时，才执行本地打包与打包验收。

### 一坑一测试

`fix` 类改动修改产品源码或运行脚本时，逐缺陷提交[回归验证记录](docs/fix-regression-evidence.md)，并在 PR 验收区链接记录和摘要结果。[一坑一测试门禁](plugins/scripts/verify-fix-regression-test.mjs)核对本次记录和所引用的测试文件，评审核实实际证据。

- **属性测试**：先写明输入范围和应始终成立的性质，再从真实数据形态设计输入生成器。固定测试和输入，记录撤回核心修复时的业务断言失败，以及恢复修复后的通过结果。
- **覆盖边界**：依赖硬件、时序或第三方行为且无法稳定生成时，保留原回归，记录原用例覆盖什么及仍需哪些真实条件。防御修复保留固定版用例。
- **兄弟路径排查**：修一个点前 grep 同类兄弟路径（其他面板、协议、分支或命令），同根因一并修复并加测。
- **显式豁免**：没有可保留的自动回归时，继续提交输入范围、性质和覆盖边界，并在已提交的 `specs/*.md` 新增 `## 无回归测试声明`（≥ 20 非空白字符），或在提交正文写 `No-Regression-Test: <原因与替代验收>`，交评审确认。

<a name="release-preflight"></a>

### 发布链路预演

打包或分发变更须在合并前预演。每条独立工作流都从无项目依赖、无发布凭据的干净环境开始，按该工作流的工作目录和顺序从锁文件安装依赖。打包改动须在受影响的目标平台运行构建步骤。分发预演须运行实际的索引生成步骤，把产物写入本地目录。[打包工作流](.github/workflows/release.yml) · [分发工作流](.github/workflows/r2-publish.yml)

逐项核对索引里的包名和版本，检查漏列、多列及版本差异。允许上架的范围取自该版本已有市场描述且处于 `preview` 档的插件，版本取自各插件的包清单。[插件档位](app/config/plugin-tiers.json) · [市场描述与索引入口](app/scripts/build-plugin-index.mjs)

<a name="desktop-ac"></a>

### 合并前实测必验桌面交互

本地证据格式和检查命令见 [桌面验收证据](app/docs/desktop-acceptance.md)。

工单标记为必验的桌面交互，合并前须在隔离桌面 Dev 上逐项通过。记录实测构建指纹及其来源提交。使用最终 PR head 构建，或列出实测树与待合并树的构建输入及其指纹，证明两者等价。

每个必验项按工单编号关联操作、实际结果与可复核的运行记录。连续编辑须在同一节点上按用户操作顺序完成，保留上一步的状态。Agent 核对构建指纹，并按验收编号对照实际结果判定是否通过。
- **本机启动正式包实测**：从当前 shell 启动 `/Applications` 正式包前先清掉继承的 `ELECTRON_RUN_AS_NODE`（会让 Electron 以 Node 模式立即退出，表现为「启动无窗口」）与指向 Dev 数据目录的 `DSH_HOME`；用独立 profile 启动，严格区分正式版、Dev 与 DS Bot，勿互相替换或混用用户数据。

## 合并与复核

1. **合并前验收。** 对已确认范围的产品改动，在任务的隔离测试环境用待合并版本，从用户实际入口逐项操作到可观察的最终结果，记录版本、步骤和结果。协调 Agent 从 PR 可追溯到研究依据，并用运行结果核对所选方案。UI 改动同时核对实际状态和可见结果，并与演示对照。涉及尺寸、位置或可点击范围的界面，按预期核对相关几何和命中情况。涉及快速连续操作、恢复历史或保存重开时，按受影响的实际顺序连续操作，复核各个关键状态。候选提交或合入基线变化时，重验受影响的路径，或按上文证明构建输入等价。任一必验项失败或缺少结果证据，先解决再合并。
2. **自动合并。** 验收通过且用户未明确限定“仅本地”“只开 PR”或暂停时，必须直接执行推分支 → 开 PR → 独立评审 → 等待分支保护要求的检查并入队合并 → 合并后 Dev 同步复核 → 清理工作树，禁止停下来向用户二次确认是否开 PR 或合并。发起合并时将请求绑定到已验的 PR 提交；仓库要求排队时，以该提交入队并跟到实际合入。等待检查只盯必需项，优先使用 `node plugins/scripts/pr-wait.mjs --pr <PR> --until checks --required`（会对照分支保护校验全部必需上下文均已上报并转绿）；若直接使用裸 `gh pr checks <PR> --required --watch`，注意其在延迟创建的聚合检查（如 `Static L0 QA & Tests`）出现前可能提前退出，须确认 5 项必需上下文全部齐全并通过。更新 PR 标题或正文尽量在推送最终提交前（或 CI 结束后）完成，避免推送后立刻 `gh pr edit` 触发 `edited` 事件打断同 SHA 在途 `Quality Gate`。提交变化就回到合前验收。纯开发文档按上表核验。
   - **入队口径**：`BEHIND` 不因追 main 重落基——同一 head SHA 的必需 check 全绿、在 PR Review 或 PR 评论留下绑定该最终 head SHA 的独立评审 PASS 记录（强推或补提交后须重评留痕）、`merge-tree` 与当前 `origin/main` 干净即可入队；上文「工作区元数据」的 `bundle.lock.json` 重算约束仅在 PR 自身改动 `bundle.lock.json` 时触发（远端 `pull_request` / `merge_group` CI 会经 `workspace-check.mjs --check` 校验 `bundle-lock.mjs --check`，未改锁文件的 PR 无需为追 main 重算）。`DIRTY` 是真冲突，必须更新基线后再入队；被 merge queue eject 且失败点不是已知竞态时停下回报，不循环重排。
3. **合并后复核。** 确认 PR 已合并并记录合入提交，快进本地 `main`，保留已有的未提交改动。涉及已安装插件时，协调 Agent 在原任务中跟到最新 `origin/main` 的产物完成 Dev 物化和重载，并取得 Dev 运行态的构建指纹与验收记录。[Dev 同步命令](plugins/README.md#本地开发与交付)
   - **多 Agent 共享 Dev 锁排队与幂等跳过**：同步与重启共享 Dev 时默认使用 `corepack yarn omnimux:sync --isolated --wait <插件>` 与 `corepack yarn omnimux:restart dev --wait`。遇活动 `operation.lock` 或 `.materialize.lock` 时须自动等待/定时复查，若目标 Profile 的 `.materialize-snapshots/.materialize-source.json` 已覆盖当前 `origin/main`（祖先 SHA 且物理产物指纹一致）会自动跳过重复物化；**禁止把同步命令丢给用户手动补跑**，仅当等待超时或遇到损坏/软链等不安全锁时才停下上报。
   - 同一任务记录合入提交、本地 `main`、物化源提交、Dev 实际运行版本和验证结果。以适用的运行验证完成为任务完成条件。任一步受阻时记录该步和具体原因，由负责合并的 Agent 持续跟进。
   - 在受影响的桌面端、浏览器或其他目标平台按同一验收项复走关键用户路径，补查相邻受影响交互。纯文档改动在合入版本复核变更条款及其入口。
   - **主检出非预期脏改动疏通与分流**：合并同步或复核遇主检出阻断性脏改动时，严禁直接丢弃或原地改写主目录；须运行 `bash plugins/scripts/worktree.sh rescue-primary` 将阻断改动原子迁出至 `.worktrees/rescue-primary-*`（双校验一致后清理主目录并快进 `main`），再在独立工作树过公开仓红线并按 4 类分流（默认 Fail-Closed，无法 100% 确认归属类型 0/1 一律进类型 2 停下审核）：① **类型 0（已合入冗余）**——与 `origin/main` 逐字一致或经 `git log` 实证被已合 PR 完全覆盖且无新增有效信息 → 附 PR 证据直接清理 rescue 工作树；② **类型 1（确定性低风险改动）**——意图清晰、非半成品，且仅限纯文档/规则补漏、明确笔误或单点确定性修复/补测（不触及锁文件、依赖、CI/发版链、守卫脚本、公共契约或 UI 设计）→ 走标准 PR、独立评审与 CI 入队合并收尾；③ **类型 2（需人工审核）**——高影响边界、产品/UI 变更、意图不明/半成品或与 `origin/main` 冲突 → 保留本地工作树不推送，汇报 diff 摘要与建议待确认；④ **类型 3（污染/疑似敏感）**——命中密钥/内部地址/本机路径或未忽略日志缓存 → 严禁推送或开 PR，保留隔离并请求确认丢弃。
4. **失败处理。** 两轮验收和必需检查中的可修复问题都由 Agent 定位、修复并重测。合并前更新原 PR，合并后从最新 `main` 开修复 PR，把漏验的场景和判定证据补进验收，走同一流程直到合入版本复核通过。需要改变需求、验收标准或取得任务以外的授权时，说明具体决定或缺少的权限。
5. **收尾验收。** 协调 Agent 随任务记录自建的工作树、本地分支和隔离测试资源，包含修复 PR。合入版本复核通过后，先把演示与实测证据保存到工作树以外的获准位置，再关闭测试资源。清理前确认任务归属、无待保留的改动，并核对每个本地分支对应已合并 PR 的最终提交和已进入远端目标分支的合入提交。压缩合并或验收时切到分离 HEAD，仍以任务记录和 PR 逐项核对。清理后分别确认工作树目录、Git 工作树登记、本地任务分支和隔离测试资源均已释放，再报告完成。有保留要求或清理受阻时，记录具体剩余项及原因。
   - 压缩合并后，清理前确认本地任务分支指向最终 PR head，再用 `git rev-parse <提交>^{tree}` 比较本地任务分支和合入提交的树 ID。整树有差异时，以下两项均通过后才继续清理工作树和本地分支。

     1. 用 `git merge-tree --write-tree <合入提交>^1 <最终 PR head>` 在合入提交的第一父提交上无冲突重放本 PR。确认重放树 ID 与实际合入提交的树 ID 一致，以此核对同一第一父提交上的完整合入增量。
     2. 用 `git merge-base <最终 PR head> <合入提交>^1` 取得共同基线，沿目标分支的第一父提交链逐项核对从共同基线到合入提交第一父提交的合入记录，证明整树的其余差异全部来自其中已合入的并行 PR。

   - 默认用非强制 `git worktree remove` 清理工作树、用 `git branch -d` 删除本地任务分支，禁止强制删分支（`-D`）。仅当工作树内所有嵌套 `.git` 及 `modules/` 均为 `.gitmodules` 已声明子模块，且已核对子模块洁净、匹配 `HEAD` gitlink、无在途 Git 操作、工作树未锁定且无兄弟 `alternates` 依赖时，`worktree.sh` 可使用单次 `--force` 完成清理；压缩合并后 `-d` 拒绝删分支或 Git 拒绝清理时保留对应资源并记录原因。

## 交付、证据分级与发布授权

- **证据分级报告**：汇报必须明确区分并单独写明以下状态——① CI/静态门禁、② 本机构建与单测、③ Worktree 真实浏览器/Dev 运行态验证、④ 真实模型/网关调用、⑤ 人工视觉验收；离线/mock 测试或 HTTP 200 不得冒充真实模型或端到端验收，未跑项显式标明未执行。`⑤ 人工视觉验收` 仅作状态汇报，除非用户明确要求先审再合，否则不阻塞自动合并。
- **正式发布另行授权**：公开 tag、GitHub Release、npm 发布、R2 分发同步及 `--prod` 均须取得明确发布授权，只基于合入 `main` 的已审查提交构建。日常验收使用测试环境；桌面和插件同步入口见 [桌面规则](app/AGENTS.md) 与 [插件规则](plugins/AGENTS.md)。
