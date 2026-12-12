# Dev 同步时的配置预检

关联 #845 的插件同步验收。完成桌面升级后，普通 Node 可能无法直接加载归档内的 Schemastery。此时预检根据目标应用的实际导出生成最小替身。[主插件配置](../plugins/plugins/omnimux/src/config.js)使用了[宿主提供的 volatile 方法](../app/deepseek-harness/vendor/schemastery/src/index.ts)，但预检只实现了 default 等方法，加载主插件时中断。

在[预检的公共 schema 节点](../plugins/scripts/verify-profile-preflight.mjs)上补充这一个链式方法。保持真实包优先、目标应用的导出检查、工具契约检查与原有回滚逻辑。该脚本只演练接口签名，配置的动态读取和保存仍由真实宿主处理。[共享 Dev 操作步骤](../plugins/README.md#重建并升级共享-macos-dev)不变。

## 回归验证

### 主插件默认字段的 volatile 声明中断启动预检

- 输入范围：目标应用提供 Schemastery 默认导出，隔离插件无法从普通 Node 路径解析该包。覆盖主插件使用的对象、字典联合和字符串三类默认值。
- 性质：每类字段均可在 default 后声明 volatile，预检能执行主插件 apply，并标明调用了宿主替身。
- 属性用例：`plugins/scripts/verify-profile-preflight.test.mjs`
- 撤回后失败：基线 1f9b2053 和同一组 14 个用例中，新增用例在导入配置时报告 z.object(...).default(...).volatile is not a function，预检返回 1，其余 13 个通过。
- 恢复后通过：执行 node --test plugins/scripts/verify-profile-preflight.test.mjs，14 个用例全部通过。新增用例检查主插件 apply 成功且预检报告一次替身解析。
- 覆盖边界：仅核验物化预检的配置声明，未模拟运行时响应式引用。原有真实包优先、版本冲突、缺少导出及工具输出缺失的断言保留。
