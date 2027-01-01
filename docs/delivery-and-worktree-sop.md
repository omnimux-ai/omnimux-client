# 交付、合并队列、工作树与验收操作手册

本文档承接根目录 [AGENTS.md](../AGENTS.md) 拆出的低频操作细则；根文档保持常驻地图与硬红线。

## 发布链路预演细则

打包或分发变更须在合并前预演：

1. 每条独立工作流从无项目依赖、无发布凭据的干净环境开始，按该工作流的工作目录和顺序从锁文件安装依赖。
2. 打包改动须在受影响的目标平台运行构建步骤。
3. 分发预演须运行实际的索引生成步骤，把产物写入本地目录（[打包工作流](../.github/workflows/release.yml) · [分发工作流](../.github/workflows/r2-publish.yml)）。
4. 逐项核对索引里的包名和版本，检查漏列、多列及版本差异。允许上架范围取自该版本已有市场描述且处于 `preview` 档的插件，版本取自各插件包清单（[插件档位](../app/config/plugin-tiers.json) · [市场描述与索引入口](../app/scripts/build-plugin-index.mjs)）。

## 必验桌面交互与正式包启动细则

- 本地证据格式和检查命令见 [桌面验收证据](../app/docs/desktop-acceptance.md)。
- 工单标记必验的桌面交互须在合并前于隔离桌面 Dev 逐项通过，记录实测构建指纹及其来源提交（使用最终 PR head 构建，或列出构建输入及指纹证明等价）。
- 连续编辑须在同一节点上按用户操作顺序完成，保留上一步状态；Agent 核对指纹并按验收编号判定。
- 从当前 shell 启动 `/Applications` 正式包前先清除继承的 `ELECTRON_RUN_AS_NODE`（避免以 Node 模式立即退出导致无窗口）与指向 Dev 数据目录的 `DSH_HOME`，并使用独立 profile 启动，严禁混用正式版、Dev 与 DS Bot 用户数据。
- 运行桌面端 Electron E2E 时可设置 `OMNIMUX_E2E_BACKGROUND=1` 启用非抢焦点后台模式。
- 日常仓库代谢与门禁自检入口：`corepack pnpm --dir plugins run audit:specs`（只读审计 `specs/` 生命周期与断链）与 `corepack pnpm --dir plugins run test:gate-mutations`（核心门禁变异测试）。

## Agent 主导的本地发布控制面与演练

桌面端本地发布流程统一收口于 `release-ctl` 状态机与零特权回环演练，完整操作规约见 [.agents/skills/agent-release-ops/SKILL.md](../.agents/skills/agent-release-ops/SKILL.md)：

1. **状态与预检**：`corepack pnpm release:ctl status --json` 查看工作区版本、插件档位统计、候选账本与下一步合法动作；`corepack pnpm release:ctl preflight --version <x.y.z> --channel beta --json` 校验版本一致性、插件分层、DSH 元数据、公开仓边界与渠道准入。
2. **解耦晋升与单调放量**：同一份签名 `x.y.z` 产物经 `register` 与 `qualify` 后，可先通过 `plan-promote --channel beta` 晋升测试渠道（不改动 `releases/latest/*` 与 `plugins/dsh-index.json`），再晋升 `stable`（默认 `10%` 灰度），随后仅通过 `plan-rollout` 单调推进至 `30%` / `100%`。
3. **零特权回环演练**：`corepack pnpm release:drill --json` 无需管理员权限、不修改 `/etc/hosts` 或系统钥匙串，直接调用桌面端真实 Manifest v2 校验与下载器模块验证 7 项端到端场景（含篡改签名、篡改安装包、强更下限、止血不降级与前向修复）。
4. **紧急止血与审批哈希**：遇严重线上故障使用 `plan-stop-bleed`（必填 `--expected-live-version`、`--target-version`、`--reason` 并校验已归档快照签名及产物可达性），所有真实写远端操作执行前必须向用户展示 `approvalSummaryZh` 并传入匹配的 `--confirm-human-approval <approvalHash>`；紧急回切仅拦截未升级设备，已升级设备仍须发布更高版本修复包向前覆盖。
5. **账本边界**：本地不可变候选账本位于已忽略的 `app/.build/release-ledger/`，严禁提交进 Git 或写入凭据密钥。
6. **云端工作流对齐**：[R2 分发工作流](../.github/workflows/r2-publish.yml) 支持 `publish`、`partial`、`rollout`、`stop-bleed` 四模式与 `beta`/`stable` 解耦渠道（规划与输入校验收口于 `app/scripts/r2-publish-plan.mjs`）。每次发布与放量会自动将清单及签名原字节归档至 `api/desktop/snapshots/<channel>/v<version>/`，供云端 `stop-bleed` 免本地目录拉取验签回切；`beta` 渠道发布与按渠道清缓存（`cf-purge-cache.mjs --channel beta`）不触碰 `releases/latest/*`、`plugins/dsh-index.json` 或 `stable` 清单。配套 [自动灰度推进工作流](../.github/workflows/r2-auto-rollout.yml) 每小时只读评估 `stable` 渠道并在 `09:00–22:00 Asia/Shanghai` 窗口按 `10% → 30% → 100%`（各驻留 12 小时）单调推进，遇 `OMNIMUX_AUTO_ROLLOUT_PAUSED=true`、`release-blocker` 工单、`api/desktop/rollout-state/stable.json` 止血锁定、签名或产物校验失败、以及权威安装包冒烟未通过时自动刹车（与 `r2-publish.yml` 共享 `r2-live-stable` 并发锁）。

## 界面改动实测证据与端到端门禁配合

修改前端源码（`/src/client/`、`/extension/src/`、`/client/` 及 `.jsx`/`.tsx`/`.css`）时，质量闭环门禁与二进制媒体零新增门禁同时生效，按以下顺序落盘可一次通过：

1. **浏览器验收通道**：使用 `ego-browser` 新建独立命名任务空间（完成后 `finish({ keep: [] })` 清理）或仓内 `corepack pnpm --dir plugins run test:worktree-web`，严禁在仓外自写直连调试端口的临时脚本。
2. **截图与结构化记录分置**：原始 PNG 截图仅存仓外或已忽略目录（如 `.workbuddy/evidence/`）供目视核验与 PR 附件，严禁提交进 `docs/evidence/`；在 `docs/evidence/<task>-qa.json`（或 `.md`、`.agent-reports/` 下同类纯文本记录）提交结构化验收记录（覆盖亮/暗主题、窄屏与未测项声明，不含本机路径与真实用户账号）。
3. **验证先后顺序与新鲜度窗口**：在编写或修改端到端测试（`*.e2e.test.*`、`/tests/e2e/`、`/e2e/` 或 `/tests?/*.spec.{ts,js}`）之前须先落盘上述验证证据，且证据修改时间须不早于任务改动集合内所有非历史 `specs/*.md` 的最新时间并落在 4 小时有效窗口内；若规格有实质性修订，须重跑受影响验证并更新证据记录，禁止仅改写时间戳。

## 自动合并与入队口径

1. 等待必需检查优先使用 `node plugins/scripts/pr-wait.mjs --pr <PR> --until checks --required`（会对照分支保护校验全部必需上下文均已上报并转绿）。若使用裸 `gh pr checks <PR> --required --watch`，注意其在延迟创建的聚合检查（如 `Static L0 QA & Tests`）出现前可能提前退出，须确认 5 项必需上下文全部齐全并通过。
2. `Quality Gate` 仅在 `opened`、`synchronize`、`reopened` 与 `merge_group` 触发；PR 阶段按分片执行受影响测试，`merge_group` 始终执行全量矩阵。
3. `BEHIND` 不因追 `main` 重落基：同一 head SHA 必需检查全绿、PR Review 或评论留有绑定该最终 head SHA 的独立评审 PASS 记录、且 `merge-tree` 与 `origin/main` 干净即可启用 Auto-Merge（`gh pr merge <PR> --auto --squash`）或直接入队。
4. `DIRTY` 属于真冲突，必须更新基线后再入队；被 merge queue eject 且失败点不是已知竞态时停下回报，不循环重排。

## 共享 Dev 锁排队与主检出脏改动疏通

- **三层互斥锁序（无死锁）**：共享 Dev 操作统一遵守 `operation.lock`（升级事务，`dev-upgrade-lock.mjs`） → `runtime-lease.json`（运行时租约，`dev-runtime-lease.mjs`，覆盖 `sync`、`restart`、`cdp-verify`、`unlock`） → `.materialize.lock`（物化文件锁，`profile-lock-archive.py`）。父进程通过 `OMNIMUX_DEV_RUNTIME_LEASE_ID` 传递可重入租约，子进程退出不释放父租约；死进程与过期租约安全回收，软链或损坏锁文件 fail-closed。
- **共享 Dev 合并同步与条件重启**：
  - 合后同步优先使用 `corepack yarn omnimux:sync-dev`（或 `corepack yarn omnimux:sync --coalesce`），零常驻进程文件队列自动在短防抖窗口内把并发合入请求合并为 1 次 `sync-to-app.sh --isolated` 物化与 1 次条件重启，已被覆盖的 Follower 直接跳过并退出 `0`。
  - `corepack yarn omnimux:restart dev --wait` 已统一走 `plugins/scripts/app-restart.mjs`（移除裸 `pkill -f`），默认启用**指纹条件重启**：运行态与磁盘哈希一致直接跳过、仅前端 `lib/client.js` 变更自动降级为无损页面刷新、宿主入口变更或调试口不可用时才优雅重启（需强制重启时传 `--force`）。
  - `verify-dev-cdp.mjs`（支持 `--out` 独立输出报告）与 `dev-app-unlock.mjs` 均已接入运行时租约，避免并发操控互相打断。
  - 原 `corepack yarn omnimux:sync --isolated --wait <插件>` 仍保持兼容并自动申请 `sync` 租约。禁止将同步命令丢给用户手动补跑，仅超时或遇损坏/软链锁时停下上报。
- **主检出阻断性脏改动（`rescue-primary`）**：严禁直接丢弃或原地改写主目录。运行 `bash plugins/scripts/worktree.sh rescue-primary` 原子迁出至 `.worktrees/rescue-primary-*`（双校验一致后清理主目录并快进 `main`），再在独立工作树过公开仓红线并按 4 类分流（默认 Fail-Closed）：
  1. **类型 0（已合入冗余）**：与 `origin/main` 逐字一致或经 `git log` 实证被已合 PR 覆盖且无新增信息 → 附 PR 证据清理 rescue 工作树。
  2. **类型 1（确定性低风险改动）**：意图清晰、仅限纯文档/规则补漏、笔误或单点确定性修复/补测（不触及锁文件、依赖、CI/发版链、守卫脚本、公共契约或 UI 设计）→ 走标准 PR 与独立评审入队。
  3. **类型 2（需人工审核）**：高影响边界、产品/UI 变更、意图不明或冲突 → 保留本地工作树不推送，汇报 diff 摘要待确认。
  4. **类型 3（污染/疑似敏感）**：命中密钥、内部地址、本机路径或未忽略日志缓存 → 严禁推送或开 PR，保留隔离并请求确认丢弃。

## 压缩合并树等价核对与工作树清理

清理前确认任务归属、无待保留改动，先把演示与实测证据保存到工作树以外的获准位置再关闭测试资源，并核对本地分支指向最终 PR head。用 `git rev-parse <提交>^{tree}` 比较本地任务分支与合入提交的树 ID；整树有差异时须同时满足：

1. `git merge-tree --write-tree <合入提交>^1 <最终 PR head>` 的重放树 ID 与实际合入提交树 ID 一致。
2. 通过 `git merge-base <最终 PR head> <合入提交>^1` 沿目标分支第一父提交链逐项核对合入记录，证明其余差异全部来自已合入并行 PR。

默认用非强制 `git worktree remove` 与 `git branch -d`（禁止 `-D`）。仅当所有嵌套 `.git` 及 `modules/` 均为 `.gitmodules` 已声明子模块、洁净匹配 gitlink、无在途 Git 操作、未锁定且无兄弟 `alternates` 依赖时，`worktree.sh` 可使用单次 `--force` 完成清理；压缩合并后 `-d` 拒绝删分支或 Git 拒绝清理时保留对应资源并记录原因。清理后分别确认工作树目录、Git 工作树登记、本地任务分支和隔离测试资源均已释放。

## 推送前隐私检查

已配置仓库钩子的检出在实际推送前检查 Git 提供的待推引用及新增提交。提交前检查继续验证暂存区。待推检查需要 Node.js、Gitleaks 和可用的远端基线。待推范围排除服务器已存在且本地可读的引用。基线在本地不存在时，先获取对应远端对象再重试。

检查覆盖中间提交的增量、提交和附注标签说明、文件名及受支持的 tarball 成员。压缩包以只读方式检查，限定展开大小和成员数量。无法检查的包会明确阻断。若正常推送被误拦截，使用合成样本复现并收窄具体例外。只在受控环境处理可能含受限信息的详细结果。

未配置钩子的检出由平台支持的推送检查和合并队列保护。密钥规则与文件名、业务术语等仓库规则的作用范围不同。公开检查输出只保留结论和可公开的定位。
