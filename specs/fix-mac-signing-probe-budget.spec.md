# 修复 macOS 签名预检探针总预算与清理预算

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security, workflow
- 决策边界：调整 `app/dsh-desktop-next/scripts/mac-signing-probe.ts` 的共享墙钟总预算与临时钥匙串清理预算，消除健康解锁钥匙串在冷启动或负载下的误报超时，同时保留锁死钥匙串时的有限时间快速熔断、`SIGKILL` 强制终止、密钥环境变量剥离与证书校验语义。

### 对标 1：electron/osx-sign

- 来源：electron/osx-sign
- 固定版本：@electron/osx-sign@1.3.3
- 证据引用：https://github.com/electron/osx-sign/blob/v1.3.3/src/util-identities.ts 与 `app/dsh-desktop-next/node_modules/@electron/osx-sign/dist/cjs/util-identities.js`、`dist/cjs/util.js`
- 证据等级：source-read
- 许可证核验：BSD-2-Clause，仅查阅身份发现与子进程调用策略，未复制任何代码或资产
- 借鉴点：不以秒级极窄共享上限截断串行 `security` 与 `codesign` 子进程，承认 macOS SecurityServer 身份查询存在百毫秒至秒级抖动。
- 不采用及原因：不照搬其对 `execFile` 完全无超时上限的做法，因为无人值守本机发布在钥匙串确实锁定或弹窗阻塞时必须快速熔断而非无限挂起。
- 反面样本或已知限制：无 timeout 保护时，若 macOS 弹出 SecurityAgent 授权窗且无人点击，进程会一直挂起直到外层任务超时。

### 对标 2：electron-userland/electron-builder

- 来源：electron-userland/electron-builder
- 固定版本：app-builder-lib@26.15.7
- 证据引用：https://github.com/electron-userland/electron-builder/blob/v26.15.7/packages/app-builder-lib/src/codeSign/macCodeSign.ts 与 `app/dsh-desktop-next/node_modules/app-builder-lib/out/codeSign/macCodeSign.js`
- 证据等级：source-read
- 许可证核验：MIT，仅查阅 macOS 钥匙串创建、导入与签名重试逻辑，未复制任何代码或资产
- 借鉴点：将钥匙串多步命令与 `codesign` 签名视为秒级开销操作（其 `signAsync` 重试间隔为 5000ms），避免亚秒级阈值误杀正常临时钥匙串操作。
- 不采用及原因：不照搬其在构建中段才触发签名与重试而缺少前置快检的做法，保留独立前置探针在打包前数秒内给出明确结论。
- 反面样本或已知限制：缺少独立前置探针且子进程无界超时时，钥匙串权限异常会拖到构建中后期才暴露并浪费整段打包耗时。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动：保持 1500ms / 175ms） | 零代码变更，挂起时 1.5s 内返回 | 健康解锁钥匙串在轻负载下持续触发假阳性超时 | 串行 `security find-identity`（约 1s）加 3 次 `codesign` 超过 1.5s 时直接误报钥匙串锁定 | 放弃 |
| 方案 B（完全移除超时，对齐 osx-sign） | 彻底避免正常慢查询触发超时 | 钥匙串锁定或授权弹窗挂起时无人值守流水线永久卡死 | SecurityAgent 弹窗无人工响应时探针永不退出 | 放弃 |
| 方案 C（推荐方案：上调总预算至 10000ms、清理预算至 2000ms 并补充超时步骤诊断） | 覆盖冷启动与负载抖动，同时保留有界快速熔断与步骤定位 | 真实挂起时最多等待 10s（清理最多 2s），相比 1.5s 增加有限等待 | 若宿主极端过载致健康签名超过 10s 仍会熔断，需排查宿主负载而非盲目无限放宽 | 采用 |

### 证伪条件与最小验证

- 推翻条件：在健康解锁的 macOS 钥匙串且无弹窗阻塞条件下，实机运行探针仍因预算不足反复超时；或真实锁定钥匙串时探针未在 10s 内以 `SIGKILL` 退出并报错。
- 最小实验：使用虚拟时钟单测覆盖冷启动/负载延迟序列（1,920ms 与 3,800ms）、超预算（10,001ms）失败与临时 p12 钥匙串清理预算（>175ms 且 <=2,000ms），并在解锁本机运行 `mac-signing-probe.ts` 确认退出码为 0。
- 原创与许可证声明：全部实现与测试均为本仓原创代码，未复制 `@electron/osx-sign` 或 `app-builder-lib` 的代码或资产。

## 回归验证

### macOS 签名探针在冷启动与负载下误报超时

- 输入范围：健康解锁钥匙串下串行 4 次子进程总耗时 `[1100, 550, 150, 120]`（1,920ms）与 `[2400, 900, 300, 200]`（3,800ms），单步耗时耗尽总预算（10,001ms），以及临时 p12 钥匙串签名拒绝后的 2 步清理（`list-keychains` 与 `delete-keychain`）。
- 性质：健康高延迟序列正常返回选中证书指纹且各步 timeout 严格递减且 <= 10,000ms；超预算场景立即失败并指明非敏感步骤名（`codesign`），不继续拉起子进程；p12 清理获得 > 175ms 且 <= 2,000ms 的有界预算。
- 属性用例：`app/dsh-desktop-next/tests/shared/mac-signing-probe.spec.ts`
- 撤回后失败：仅将 `app/dsh-desktop-next/scripts/mac-signing-probe.ts` 还原为 `origin/main` 后运行 `corepack yarn vitest run tests/shared/mac-signing-probe.spec.ts`，退出码为 1（4 failed | 4 passed）：两组延迟样本均抛出 `Error: macOS signing probe timed out. Unlock the signing Keychain and allow codesign to use the private key.`；超预算用例断言 `/timed out during codesign.*unlock/iu` 失败（实际缺少 `during codesign`）；清理预算用例抛出 `AssertionError: expected 175 to be greater than 175`。
- 恢复后通过：恢复补丁后在同一工作树运行 `corepack yarn vitest run tests/shared/mac-signing-probe.spec.ts`，退出码为 0（8 passed / 8 total，Duration 1.84s）。

## 旧标准变更

- `app/dsh-desktop-next/tests/shared/mac-signing-probe.spec.ts` :: `stops immediately when codesign cannot use the key`
  - 原断言：`expect((options as { timeout: number }).timeout).toBeLessThanOrEqual(1500)`。
  - 变更原因：健康解锁的 macOS 钥匙串串行执行 `security find-identity` 与 3 次 `codesign` 在热态下已约 1.14 秒，轻负载下身份查询单次即可接近或超过 1 秒，1,500ms 共享上限会导致假阳性锁定报错。
  - 新期望与证据：改为断言 `timeout > 0` 且 `timeout <= 10_000`，仍验证有限时间与 `SIGKILL` 快速熔断语义；恢复补丁后 `corepack yarn vitest run tests/shared/mac-signing-probe.spec.ts` 8/8 通过。
