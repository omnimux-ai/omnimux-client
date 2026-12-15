# Dev 运行态无 CDP 健康清单与冒烟验证 (#1025)

> Issue: [#1025](https://github.com/omnimux-ai/omnimux-client/issues/1025)

## 交付范围

1. **桌面壳只读健康清单 (`app/dsh-desktop-next/src/runtime-health.ts`)**
   - 复用 `private-files.ts`（`atomicJson` 原子写入、`0o600` 权限、防符号链接替换与防越界读取），在当前 Desktop Home 下输出 `runtime-health.json`（`schemaVersion: 1`）。
   - 仅记录运行态健康与指纹元信息：`status`（`starting | host-ready | ready | error | exiting`）、`releaseChannel`、`appVersion`、`dshVersion`、`pid`、`processStartedAt`、`processStartEpochSec`、`hostPid`、`profile`、`hostPhase`、`hostReadyAt`、`rendererHealthy`、`firstPaintAt`、`bootErrorCount`、`lastError`（单行脱敏截断 <= 160 字符）、`safeMode`、`recoveryMode`、`plugins`（`name`、`version`、`entry`、`entrySha256`、`clientEntry`、`clientSha256`、`mtimeSec`）与 `updatedAt`，严禁写入凭证、Cookie、Token 或本机绝对路径。
   - 在 `main.ts`、`desktop-runtime.ts`、`main/windows.ts` 与 `main/shutdown.ts` 接入生命周期更新（仅由 `ownsInstance` 实例写盘）。

2. **无 CDP 默认探测 (`plugins/scripts/dev-smoke.mjs`)**
   - 默认切换到 `health-manifest` 模式：校验 `runtime-health.json` 普通文件与 schema 合法性、通过操作系统 `ps` 核验进程存活与 `lstart` 启动时间防 PID 复用、有界轮询就绪态、核对指定插件物化 SHA-256 及 mtime 与进程启动时间一致性。
   - 传统 CDP 模式保留为显式 `--cdp` 选项（及既有单元测试注入桩），默认路径不发起任何本地调试端口连接。

3. **无 CDP 受控重启 (`plugins/scripts/reload-dev-app.mjs`)**
   - `restartDevApp()` 优先核对已认证主进程 PID 与活跃 `runtime-health.json` 一致性，无须探测调试端口即可完成优雅退出、安全环境变量拉起与新 PID 就绪等待；未检测到匹配清单时回退既有端口监听校验以保持原有契约测试完整。
