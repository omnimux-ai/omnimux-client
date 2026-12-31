# 受控工作区文件与内容检索（#1499）

## 假设

1. 新增纯异步 Node 文件系统遍历服务 `src/host/workspace-search.js`（零同步文件 I/O、零 shell 或子进程调用），使用显式噪声目录黑名单（`.git`、`.jj`、`.svn`、`.hg`、`node_modules`、`.cache`、`.next`、`.nuxt`、`.pnpm-store`）替代笼统跳过所有隐藏目录，可命中 `.agents`、`.dsh`、`.venv`、`.config` 等关键工具目录以及有效符号链接目标。
2. 对根目录与每个子项/符号链接目标执行规范化 `realpath`（含断链 `readlink` 检查）隐私与受保护数据目录校验，直接检索受保护根目录时返回 `forbidden`，遍历中遇到受保护子目录或指向受保护目录的符号链接时静默跳过并只累计 `skippedProtected`，可消除路径与文件名泄露。
3. 使用确定性 O(n*m) 通配符匹配（`*`/`?`）与字面子串检索替代用户可控正则表达式，配合每分支祖先集合环检测与深度/结果/目录数/文件字节/耗时硬上限，可避免符号链接死循环、ReDoS 与无界扫描。

## 证伪方式

1. 在工作区构造 `.agents/`、`.venv/`、`.git/`、`node_modules/` 与有效符号链接目录，验证默认检索命中 `.agents`/`.venv`/符号链接目标并附带 `symlinked: true` 与 `resolvedPath`，同时裁剪 `.git`/`node_modules`；设置 `include_hidden: false` 与 `follow_symlinks: false` 时正确跳过。
2. 构造目录符号链接环、超上限结果/目录数及含 NUL 字节的二进制文件，验证不会挂起、返回 `symlinkCycles > 0`、`truncated: true` 与准确的 `truncationReason`，且 `content` 模式跳过二进制文件。
3. 对私密 Bot 目录、`privateArchives` 与受保护 `dshHome` 执行直接检索拦截测试，并在普通工作区内放置指向私密目录/受保护目录的符号链接及嵌套子目录，验证返回输出中零路径、零文件名泄露；同时验证私密 Bot 可检索自身目录但仍无法访问其他私密 Bot 与受保护数据目录。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在 `plugins/plugins/omnimux-bots` 新增 `src/host/workspace-search.js`、只读工具 `omnimux_bot_workspace_search`（32 -> 33）及 `POST /omnimux/bots/workspace/search` HTTP 路由；不修改 `app/deepseek-harness/`，不扩增 `createBotRuntime()` 既有 21 键返回面。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72
- 证据引用：https://github.com/stablyai/orca/blob/42cdd4c72/src/main/bots/bot-project-runtime-env.ts
- 证据等级：source-read
- 许可证核验：MIT / 源码仅参考设计，未复制代码或资产。
- 借鉴点：面向 Bot 工作区的环境与资产定位应当显式覆盖隐藏配置目录与链接入口，并以受控有界结果反馈给调用方。
- 不采用及原因：Orca 未结合本仓私密 Bot、`privateArchives` 与 `dshHome` 的双向 `realpath` 隐私隔离契约。
- 反面样本或已知限制：直接套用默认 `rg`/`find` 会跳过 `.agents`/`.venv` 或符号链接，若盲目加 `--follow --hidden` 又会穿透至 `.git` 或跨入私密目录。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：27ea1f092
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/27ea1f092/plugins/plugins/omnimux-bots/src/host/workspace-skills.js ; https://github.com/omnimux-ai/omnimux-client/blob/27ea1f092/plugins/plugins/omnimux-bots/src/host/folders.js ; https://github.com/omnimux-ai/omnimux-client/blob/27ea1f092/plugins/plugins/omnimux-bots/src/host/runtime-env.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有实现，原位增量演进）。
- 借鉴点：复用 `isGuardedDataDir`、`realBeyond`、断链 `readlink` 检查及每分支 `ancestorRealPaths` 环检测模式，统一工具与 HTTP 的底层搜索服务。
- 不采用及原因：继续仅依赖通用文件检索工具容易遗漏 `.agents`、`.venv`、`.dsh` 或软链入口，迫使 Agent 多次盲搜扩大范围。
- 反面样本或已知限制：单次遍历存在深度、目录数与超时上限，命中上限时必须返回显式 `truncated` 与原因。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（调用系统 `rg`/`find` 子进程） | 大仓库检索快 | 依赖外部命令可用性，难在遍历中执行私密 Bot 与 `privateArchives` 的逐项 `realpath` 拦截，有参数/符号链接越界风险 | 软链指向私密 Bot 目录时被外部进程先读取或泄露路径 | 放弃 |
| 方案 B（修改 `app/deepseek-harness/` 宿主检索工具） | 复用宿主内置检索 | 越过只读子模块边界，扩大上游升级冲突面 | 子模块升级覆盖改动或与宿主契约漂移 | 放弃 |
| 方案 C（纯异步 Node `fs/promises` + 噪声黑名单 + 逐项隐私隔离） | 零外部依赖、零 shell 风险、精确静默跳过受保护目录与软链环 | 极大目录需受深度/目录数/时间硬上限约束 | 超大单仓触发 `truncated: true` 并返回明确原因 | 采用 |

### 证伪条件与最小验证

- 推翻条件：未命中 `.agents`/`.venv` 或有效符号链接；未裁剪 `.git`/`node_modules`；符号链接环挂起；输出泄露受保护目录或私密文件内容；同步 fs 或子进程调用混入实现。
- 最小实验：编写 `workspace-search.test.js` 覆盖目录黑名单、符号链接标注与环检测、截断上限、二进制跳过、隐私与受保护根目录隔离及工具/HTTP 双端一致性，并执行回退/恢复证伪。
- 原创与许可证声明：全部实现为本仓原创编写（AGPL-3.0），未复制第三方代码或资产。

## 回归验证

### 符号链接目标隐私与受保护根目录隔离

- 输入范围：包含 `.agents/`、`.venv/`、`.git/`、`node_modules/` 与有效符号链接的普通工作区；包含自循环与父级逃逸软链、二进制 NUL 文件、超上限结果/目录数与深度的边界用例；直接检索私密 Bot 目录、`dshHome` 与根目录 `/`；在普通工作区放置指向私密 Bot 目录/文件、`dshHome`、`privateArchives` 的软链、断链与嵌套受保护子目录；以及私密 Bot 检索自身目录与跨目录逃逸软链。
- 性质：非噪声隐藏目录与有效软链命中且携带 `symlinked: true` 与 `resolvedPath`；噪声目录被裁剪；软链环与父级逃逸被检测且不挂起；受保护根目录直接检索返回 `forbidden`；遍历遇到受保护子目录或指向受保护目录的软链/断链时静默跳过并零路径、零文件名泄露；私密 Bot 仅可检索自身 `workDir` 内部。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/workspace-search.test.js`
- 撤回后失败：临时禁用 `walk()` 中软链目标的 `isInsideProtectedScope(resolved, guard)` 分支后运行 `node --test plugins/plugins/omnimux-bots/src/host/workspace-search.test.js`，断言 `output leaked vault_a_secret` 失败，退出码 `1`。
- 恢复后通过：恢复该分支后运行同一测试及受影响全量测试集，3/3 全部通过，退出码 `0`。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `5 M1 tools enforce when gating, execute double-checks, approval requests, and output.render`
  - 原断言：`memberAgent` 与 `mainAgent` 的 `mountBotTeamTools` 工具集不含 `omnimux_bot_workspace_search`（共 9 项团队配置工具）。
  - 必须改的理由：#1499 新增面向所有活跃 Bot 会话的只读并发安全工具 `omnimux_bot_workspace_search`，须纳入成员与主 Bot 可见集合（项目会话仍不可见）。
  - 新期望证据：补充 `omnimux_bot_workspace_search` 后 `tools.test.js` 全量通过，且项目会话仍为空集。
- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 32 omnimux_bot_* tools match manifest, pass 2000-char & <0.8 Dice budgets, and contain zero middle dots`
  - 原断言：断言 `defs.length === 32`，未将 `omnimux_bot_workspace_search` 纳入 `alwaysReadOnly`。
  - 必须改的理由：#1499 新增第 33 项只读工具 `omnimux_bot_workspace_search`，用例标题与总数期望同步更新为 33 并纳入 `alwaysReadOnly`。
  - 新期望证据：`defs.length === 33`、与 `dsh.manifest.json` 完全一致且通过 2000 字符、`< 0.8` Dice 与零中点检查。
- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 32 omnimux_bot_* tools enforce exact when-gating across Project, Member, Group Member, Group Admin, Main Bot, and Local CLI`
  - 原断言：用例标题写作 `32`。
  - 必须改的理由：#1499 将插件工具总数扩展为 33。
  - 新期望证据：更新标题后 `tools.test.js` 全量通过。
- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `HTTP-only private flag: omitted from AI tool schemas, rejected in tool execute, accepted via HTTP`
  - 原断言：`assert.equal(h.tools.size, 32)`。
  - 必须改的理由：#1499 新增第 33 项工具 `omnimux_bot_workspace_search` 后，`omnimux-bots` 注册工具总数变为 33。
  - 新期望证据：`assert.equal(h.tools.size, 33)` 通过，且 `omnimux_bot_create`/`update`/`approve_cli_action` 仍不含 `private` 参数。
