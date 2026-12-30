# P0 工具契约与变异模型目录门禁

- 关联工单：#1486
- 基准提交：e14c5ec798aac5314d94cc8531011959a54c30a0

## 假设

1. 将随包网关快照轮换为“下架旧文本模型 + 新增仅声明 `chat` 及 `image`/`video`/`pdf` 输入的未知 Contract v2 模型 + 纯文本模型”（并删除静态 `defaults.vision_chat` / `defaults.document_analyze`）后，`verify-cross-plugin-model-alignment` 与 `test-agent-tools` 能够端到端捕获旧枚举残留、默认置顶错误与 `vision_chat` 别名派生缺失。
2. 在 DSH 禁用 `minimum`/`maximum` 关键字的前提下，`schema-lint` 校验 `enum` 结构完整性（非空、JSON 合法值、键序无关去重、全类型匹配），配合 `execution-guard` 的有界边界探测、`testEnumBranches` 环境隔离与线性时间 `isBareOpaqueValidationError` 判定，可在数秒内拦截笼统 `invalid value` 报错、边界崩溃与 `undefined` 返回值且不阻塞慢工具。

## 证伪方式

- 在 `verify-cross-plugin-model-alignment.test.mjs` 中注入泄露旧模型 ID、置顶纯文本模型或移除多模态输入的快照，确认对齐门禁分别报出对应错误码。
- 在 `schema-lint.test.mjs` 中输入空数组、重复对象键序、非有限数值（`NaN`/`Infinity`）、`undefined` 以及各基础/复合类型不匹配的 `enum`，确认全部被拒；回退 `schema-lint.mjs` 到 `afcb5d093` 复跑以验证双向证伪。
- 在 `test-agent-tools.test.mjs` 中构造笼统报错、数字工具名报错、带修复指引报错、边界 `RangeError`、返回 `undefined` 分支与整型 `enum` 工具，同时跑通全量 210 个工具与 `omnimux_models_list` 4 个 `kind` 分支。

## 回归验证

### 变异目录快照与参数边界自愈门禁（含首轮评审修复）

- 输入范围：轮换后的隔离网关快照（下架 `gemini-3.8-flash`，新增 `synthetic-text-v2-9.0` / `synthetic-text-only-9.0` 及 `synthetic-v2-alpha` / `synthetic-v2-beta`）；`enum` 边界值（`[]`、重复字符串、乱序键重复对象、`NaN`、`Infinity`、`undefined`、`string`/`integer`/`number`/`boolean`/`null`/`object`/`array` 类型不匹配）；笼统校验错误文本（含数字工具名、`password` 误匹配、`items[0].count`、`Invalid parameter: count`、`参数无效`）与带范围/补救指引报错；全量 210 个插件工具（含 9 个 `clipCases` 工具）。
- 性质：`schema-lint` 拒绝所有非法与非 JSON 合法 `enum` 且接受合法声明；`isBareOpaqueValidationError` 在线性时间内识别笼统校验错误且无嵌套量词回溯卡顿；`probeParameterBoundaries` 覆盖 `clipCases` 工具、对整型 `enum` 注入同类型越界数值并深拷贝入参；`testEnumBranches` 复用隔离沙箱环境并拒绝 `undefined` 返回值；`mountPluginSurface` 拒绝 `.`/`..`/越界路径并在自建 `ctx` 异常时自动清理；`mock-context` 的 `on()` 卸载函数幂等且重复调用不会误删后续订阅。
- 属性用例：plugins/scripts/agent-tools-suite/schema-lint.test.mjs
- 撤回后失败：将 `plugins/scripts/agent-tools-suite/schema-lint.mjs` 临时切回提交 `afcb5d093` 后运行 `schema-lint.test.mjs`，结果为 `REVERT_EXIT=1`（4 通过 / 1 失败）。
- 恢复后通过：恢复 `schema-lint.mjs` 后重跑结果为 `RESTORE_EXIT=0`（5 通过 / 0 失败）；联合运行 `schema-lint.test.mjs`、`test-agent-tools.test.mjs` 与 `verify-cross-plugin-model-alignment.test.mjs` 共 43/43 通过（耗时 4.7s，含全量 210 个工具隔离边界探测），`node scripts/test-agent-tools.mjs --all --budget` 全部 5 层通过（171,409 字符，`budget-baseline.json` 未变动）。
- 兄弟路径排查：已同步检查 `execution-guard.mjs`（`clipCases` 边界探测、整型 `enum` 探针、`cloneArgs`、线性时间正则）、`loader.mjs`（`mountPluginSurface` 路径包含检查与异常清理）、`mock-context.mjs`（`on()` 幂等 disposer 与引用相等保护）、`verify-cross-plugin-model-alignment.mjs`（`textOnlyRotated.contract.input_modalities` 对齐 `['text']`）。
