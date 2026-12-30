# 共享运行环境配置文件与可执行探针校验（#1497）

## 假设

1. 将非敏感的运行环境配置（`pathPrepend`、`envVars` 与声明式探针 `probes`）抽象为可复用的 `envProfiles` 并绑定至 Bot 或群聊，可通过 `systemPrompt.context`（`interpolate: false`，动态通道）向会话注入当前激活环境说明与最近探针状态，既避免把解释器路径硬编码进岗位指令，又不破坏静态系统提示词前缀缓存。
2. 探针校验完全基于受限的声明式类型（`binary`、`python_module`、`path_exists`），使用 `execFile`（`shell: false`、5 秒超时、64 KiB 输出上限）并显式区分 `lstat` 与 `stat`，可精准识别断链符号链接、无执行权限文件、坏包装脚本与缺失 Python 模块，且不引入任意 shell 执行面。
3. 通过复用 `src/vendor/secret-mask.js` 的 `detectSecrets` 与 `src/vendor/memory-entries.js` 的 `looksSecret`，叠加敏感环境变量名正则与保留前缀（`DSH_*`、`OMNIMUX_*`、`LD_PRELOAD`、`DYLD_*`）校验，可阻止凭据明文写入 `envProfiles`。

## 证伪方式

1. 在临时目录创建：正常可执行二进制、指向不存在目标的断链符号链接、退出码非 0 的坏包装脚本、以及受控 Python 可执行脚本（验证模块导入成功/失败），调用 `checkEnvProfile` 确认每类状态码精准可区分且零 shell 注入。若断链或坏包装脚本被误判为可用，或发生 shell 解释执行即证伪。
2. 提交含敏感键名（如 `OPENAI_API_KEY`）、保留前缀（`DSH_HOME`）或凭据形态值的 `envProfile`，验证 `validateEnvProfile` 立即拒绝且不落盘。若放行任何凭据即证伪。
3. 临时将 `runtime-env.js` 中 `binary` 探针的 `lstat`/`stat` 断链检测移除并放宽退出码检查，运行 `runtime-env.test.js` 确认失败，恢复后确认通过。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：在 `plugins/plugins/omnimux-bots` 新增 `envProfiles` 持久字段与 Bot/Room `envProfileId`、`omnimux_bot_env` 工具（30 -> 31）、HTTP `/omnimux/bots/env-profiles*` 路由、动态 `systemPrompt.context` 注入与设置 UI；不存储明文密钥，不允许任意 shell 命令字符串探针，不修改 `app/deepseek-harness/`。

### 对标 1：stablyai/orca

- 来源：stablyai/orca
- 固定版本：42cdd4c72
- 证据引用：https://github.com/stablyai/orca/blob/42cdd4c72/src/main/bots/bot-project-runtime-env.ts ; https://github.com/stablyai/orca/blob/42cdd4c72/src/main/environment-doctor/environment-doctor-check.ts ; https://github.com/stablyai/orca/blob/42cdd4c72/src/main/environment-doctor/repo-tool-requirements.ts
- 证据等级：source-read
- 许可证核验：MIT / 源码仅参考设计，未复制代码或资产。
- 借鉴点：运行环境配置与凭据严格分层（长驻 Bot 会话不封入明文密钥）；探针带明确超时、错误脱敏尾窗与结构化状态分类，避免仅靠 `which` 命中就误判可用。
- 不采用及原因：Orca 通过 `environment-doctor` 耦合项目 `scripts.setup` 脚本执行与宿主机 Secret Store 注入，而 OmniMux `omnimux-bots` 作为客户端插件需保持零任意 shell 注入面与零明文密钥持久化。
- 反面样本或已知限制：Orca 的 `environment-doctor-check.ts` 对 `runSetup` 依赖任意仓库脚本执行且耗时可达数分钟，直接暴露为 Agent 工具会放大误操作与权限绕过风险。

### 对标 2：omnimux-ai/omnimux-client 现状基线

- 来源：omnimux-ai/omnimux-client
- 固定版本：08d8b215f
- 证据引用：https://github.com/omnimux-ai/omnimux-client/blob/08d8b215f/plugins/plugins/omnimux-bots/src/vendor/secret-mask.js ; https://github.com/omnimux-ai/omnimux-client/blob/08d8b215f/plugins/plugins/omnimux-bots/src/host/prompt.js ; https://github.com/omnimux-ai/omnimux-client/blob/08d8b215f/plugins/plugins/omnimux-bots/src/host/state.js
- 证据等级：source-read
- 许可证核验：AGPL-3.0（本仓既有实现，原位增量演进）。
- 借鉴点：复用 `secret-mask.js`（`detectSecrets`、`redactSecretsForLog`）与 `prompt.js` 的 `systemPrompt.context`（`interpolate: false`）缓存安全注入范式。
- 不采用及原因：维持将解释器路径手写进 Bot 岗位指令的现状无法跨 Bot 复用、无法执行真实可执行校验，旧项目目录变动后能力会静默失效。
- 反面样本或已知限制：在提示词静态段写入探针检测结果会造成每次重检破坏前缀缓存，因此必须放入 `systemPrompt.context` 动态段。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：继续在岗位指令记录绝对路径） | 零新工具与零 Schema 改动 | 无复用性、无法校验断链或坏包装脚本、目录迁移即失效 | 同名命令存在但目标 App 已删除时 Bot 误判可用 | 放弃 |
| 方案 B（允许任意 shell 探针命令与自定义密钥环境变量） | 灵活性最高 | 暴露命令注入与明文密钥落盘风险，违反安全边界 | 含 `;` 或凭据字符串的探针被恶意调用或日志泄露 | 放弃 |
| 方案 C（受限声明式 `envProfiles` + 无 shell `execFile` 探针 + 密钥拦截） | 跨 Bot/群复用、精准识别断链/无权限/坏脚本/缺模块、零明文密钥、缓存安全注入 | 新增 1 项工具（30 -> 31）与 `envProfiles` Schema 字段 | 极特殊自定义检测需拆解为 `binary`/`python_module`/`path_exists` 组合 | 采用 |

### 证伪条件与最小验证

- 推翻条件：探针把断链或非零退出包装脚本判为 `ok`、放行敏感键名或明文密钥、或触发 shell 解析。
- 最小实验：编写 `runtime-env.test.js` 覆盖密钥/保留键拒绝、断链符号链接、坏包装脚本、Python 模块导入、`path_exists`、删除需 `confirm: true` 与双端路由。
- 原创与许可证声明：全部实现为本仓原创编写（AGPL-3.0），未复制第三方代码或资产。

## 回归验证

### 断链可执行文件探针分类

- 输入范围：`binary` 探针指向已删除目标的断链符号链接时，同时覆盖健康二进制、无执行权限文件、非零退出坏包装脚本（含凭据脱敏）、版本不匹配、`python_module` 导入、`path_exists`、隐私目录拦截与蛇形探针参数兼容。
- 性质：断链可执行文件必须精确返回 `broken-symlink` 而非 `missing`；坏包装脚本不得泄露凭据形态文本；隐私 Bot 目录与归档目录在保存与执行探针两个阶段均被拦截。
- 属性用例：`plugins/plugins/omnimux-bots/src/host/runtime-env.test.js`
- 撤回后失败：临时移除 `inspectExecutablePath` 中 `linkInfo.isSymbolicLink()` 分支后运行 `node --test src/host/runtime-env.test.js`，断言 `'missing' === 'broken-symlink'` 失败，退出码 `1`。
- 恢复后通过：恢复该分支后运行同一测试，3/3 全部通过，退出码 `0`。

## 旧标准变更

- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `5 M1 tools enforce when gating, execute double-checks, approval requests, and output.render`
  - 原断言：`memberAgent` 与 `mainAgent` 的 `mountBotTeamTools` 工具集不含 `omnimux_bot_env`（共 7 项团队配置工具）。
  - 必须改的理由：#1497 新增面向所有活跃 Bot 会话的 `omnimux_bot_env` 工具（`list`/`get` 只读并发安全，`save`/`delete`/`check` 非并发安全，其中 `save`/`delete` 仅主 Bot），须纳入成员与主 Bot 可见集合（项目会话仍不可见）。
  - 新期望证据：补充 `omnimux_bot_env` 后 `tools.test.js` 全量通过，且项目会话仍为空集。
- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 30 omnimux_bot_* tools match manifest, pass 2000-char & <0.8 Dice budgets, and contain zero middle dots`
  - 原断言：断言 `defs.length === 30`，未涵盖按动作区分并发安全性的 `omnimux_bot_env`。
  - 必须改的理由：#1497 新增第 31 项工具 `omnimux_bot_env`，用例名与总数期望同步更新为 31，并将 `omnimux_bot_env` 纳入 `actionGatedReadVerbs`。
  - 新期望证据：`defs.length === 31`、与 `dsh.manifest.json` 完全一致且通过 2000 字符、`< 0.8` Dice 与零中点检查。
- `plugins/plugins/omnimux-bots/src/host/tools.test.js` :: `all 30 omnimux_bot_* tools enforce exact when-gating across Project, Member, Group Member, Group Admin, Main Bot, and Local CLI`
  - 原断言：用例标题写作 `30`。
  - 必须改的理由：#1497 将插件工具总数扩展为 31。
  - 新期望证据：更新标题后 `tools.test.js` 全量通过。
- `plugins/plugins/omnimux-bots/src/host/privacy.test.js` :: `HTTP-only private flag: omitted from AI tool schemas, rejected in tool execute, accepted via HTTP`
  - 原断言：`assert.equal(h.tools.size, 30)`。
  - 必须改的理由：#1497 新增第 31 项工具 `omnimux_bot_env` 后，`omnimux-bots` 注册工具总数变为 31。
  - 新期望证据：`assert.equal(h.tools.size, 31)` 通过，且 `omnimux_bot_create`/`update`/`approve_cli_action` 仍不含 `private` 参数。
