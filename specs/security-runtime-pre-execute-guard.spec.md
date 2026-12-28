# 宿主 `tools/pre-execute` 运行时硬护栏与审批门禁（#1362）

## 目标与范围

在执行中枢 `plugins/plugins/omnimux/src/tools/runtime-guard.js` 实现并挂载 `tools/pre-execute` 前置安全护栏（`prepend: true`，不新增 `ctx.provide` 服务，`homeDir` 与 `dshHomeDir` 保持独立），将原先仅靠提示词软约束的三类高风险动作下沉为确定性运行时策略：

1. **凭据与私密路径硬拒（`kind: 'deny'`）**：对路径/命令参数（含 `pathOrUrl`、`mediaPaths`、`coverPath`、`sourcePaths`、`filePaths` 等，跳过 `content`/`old_string`/`new_string`/`prompt` 等正文/代码字段）执行去混淆与规范化，阻止访问 `.ssh`、`.aws`、`.gnupg`、`.kube`、`.docker/config.json`、`.netrc`、`.npmrc`、`.pypirc`、`.git-credentials`、`Library/Keychains`、私钥材料（`.pem`/`.p12`/`.pfx`/`.p8`/`.jks`/`.keystore`/`.ppk`/`.kdbx`/`.key`/`id_rsa`/`id_ed25519_sk` 等，豁免模板后缀）、非模板 `.env*`/`*.env` 以及 `$DSH_HOME` 凭据/令牌/Cookie 文件，覆盖 `~`、`$HOME`、`$DSH_HOME`、`%USERPROFILE%`、`%DSH_HOME%`、PowerShell `$env:*` 与 `..` 穿越，并拦截 `printenv`、`env` dump、`export -p`、`/proc/*/environ`、带参数 `op read` 与 `security find-*-password` 命令。
2. **外部实时发布审批（`kind: 'ask'`）**：拦截 `omnimux_publish_create` 与 `social_publish_manage` 实时发布/排期动作（`confirm_publish`、`publish_now`、`schedule_publish`、`reschedule`）；目标工具尚未实现服务端 `dry_run` 前不予豁免。
3. **高额/批量/未知价格媒体提交审批（`kind: 'ask'`）**：通过 `evaluateCatalogMediaCost` 解包 `accountCatalog.resolve().snapshot` 并支持内联 `model@group` 与 BYOK 渠道组；拦截非 `dry_run` 且非 `task_id`/`task_ref` 续查的 `omnimux_{image,video,audio}_submit` 高额（> 50 点）、批量（>= 4 项）、非有限数量/上限（如 `Infinity`）、未知价格/快照或默认模型不可解析（未声明 `max_points` 或 `allow_unknown_cost`）或费用评估异常调用。

## 契约依据

- 对照 `app/deepseek-harness/packages/core/tools/src/pipeline.ts` 与 `contracts.ts`：`tools/pre-execute` 返回 `{ kind: 'ask', reason, displayReason: { en, zh } }` 后由宿主 `ToolsService.serviceAsk()` 统一调用 `ctx.approval.request()`，仅 `'allowed-once'` 放行，缺失 `ctx.approval`、无 `exec.agent`、拒绝或不可用均 fail-closed 拒止。
- 同步更新 `plugins/docs/contracts/plugin-security-boundaries.md` 新增第 7 节。

## 验收标准

1. `runtime-guard.test.js` 覆盖直接/展开/穿越/混淆/Shell 敏感输出、`write`/`edit` 正文与 `src/keychain/types.ts` 无误拦、独立 `homeDir`/`dshHomeDir`、实时发布无 `dry_run` 绕过、真实快照解包与内联 `@group`/BYOK/非有限数/缺失快照 fail-closed、取消信号、`ctx.effect` 幂等卸载清理以及 `serviceAsk` 四种审批结果与缺失审批 fail-closed。
2. 不影响 `apply.test.js`（隔离 `HOME`/`DSH_HOME`）、`verify-no-cycles.mjs`、`verify:tools`、`test:agent-tools` 与 `check:boundaries`。
