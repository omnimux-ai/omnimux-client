# macOS 安装包的 Host 冒烟检查

封包后验证使用归档的真实路径启动 Host。Apple Silicon 对 Intel 包执行 Rosetta 冒烟时，隔离 Profile 给 Host 180 秒启动时间，原生验证使用产品默认的 60 秒。

## 回归验证

### 归档路径别名

- 输入范围：安装包归档目录的路径和指向同一归档的软链接。
- 性质：Host 启动收到真实路径，并仍用独立环回端口运行。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-host-smoke.spec.ts`
- 撤回后失败：运行 `corepack yarn vitest run tests/shared/packaged-host-smoke.spec.ts`，实际传入预检路径的别名，与真实路径断言不符，命令退出 1。本机既有 x64 包从路径别名启动时，Host 在进入应用启动逻辑前退出。
- 恢复后通过：同一测试覆盖直达路径和软链接，Host 收到真实路径，端口仍由系统分配。

### Rosetta 下的启动时限

- 输入范围：原生包冒烟与显式通过 Rosetta 验证的 Intel 包冒烟。
- 性质：原生 Profile 沿用 60 秒，Rosetta 验证使用 180 秒，随后执行同一套 Host 断言。
- 属性用例：`app/dsh-desktop-next/tests/shared/packaged-host-smoke.spec.ts`
- 撤回后失败：运行同一测试，Rosetta 的 Profile 读到 60 秒，预期为 180 秒。本机复测既有 x64 包时，原生默认时限在 60 秒中止；诊断将隔离 Profile 时限调至 180 秒后完整启动并通过同一组 Host 检查，耗时约 79 秒。
- 恢复后通过：同一测试分别读到原生 60 秒与 Rosetta 180 秒，两种输入均保留动态端口和真实路径断言。
