# 多 Agent 共享 Dev 同步排队等待与来源 SHA 幂等跳过

## 背景

多会话并发合入 `main` 时，共享 Dev 的物化与重启存在三个摩擦点：

1. `sync-to-app.sh`、`sync-stable.sh` 检测到存活 `operation.lock` 或被占用的 `.materialize.lock` 时立即 fail-fast（退出码 `4`），没有排队等待能力。
2. `app/scripts/omnimux.mjs restart dev`、`app-restart.mjs` 与 `reload-dev-app.mjs` 遇到活动升级锁直接失败返回。
3. Profile 缺少来源提交与产物指纹记录，等待锁释放的后发任务无法判断目标 Profile 是否已包含 ≥ 目标 `origin/main` 的提交，容易重复建树、构建与物化。

## 方案

1. **锁排队（`--wait [seconds]` / `--no-wait` / `OMNIMUX_LOCK_WAIT_SECONDS`）**
   - `plugins/scripts/profile-lock-archive.py` 区分 `ActiveUpgradeLockError`（合法 JSON 且 PID 存活）与其他不安全/损坏/软链错误（保持 `ValueError`，立即 fail-closed，绝不等待）。
   - `check-locks` 与 `lock` 默认 `wait=0`（兼容既有 fail-fast 测试），传 `--wait <sec>` 时按 `OMNIMUX_LOCK_POLL_MS`（默认 `1000ms`，范围 `10..5000ms`）轮询等待，多 Profile 抢锁失败立即关闭本轮已开 FD 防死锁，拿全 `.materialize.lock` 后二次核对 `operation.lock` 防 TOCTOU。
   - `plugins/scripts/dev-upgrade-lock.mjs` 新增 `waitForDevUpgradeLock` / `waitForDevUpgradeLockAsync` 与 CLI `--wait` / `--no-wait`；`app/scripts/omnimux.mjs restart dev`、`plugins/scripts/app-restart.mjs` 与 `plugins/scripts/reload-dev-app.mjs` 同步支持等待 `active-lock` 释放。
2. **来源 SHA 幂等跳过（`.materialize-snapshots/.materialize-source.json`）**
   - `profile-lock-archive.py` 新增 `check-sync-source` 与 `record-sync-source`：按插件记录 `sourceSha`、`package.json`（快照与已安装）SHA-256、入口文件及可选 `lib/client.js` SHA-256；全量同步额外记录 `dshUiKitSha`、`dshUiKitIndexSha256` 与 `presetsSha`。
   - 仅当目标 SHA 等于已记录 `sourceSha` 或为已记录 `sourceSha` 的 Git 祖先，且上述物理非软链文件指纹全部匹配时返回 `covered: true`（`node_modules/<name>` 兼容 pnpm `isolated` 软链，但校验解析后落在 `profile/node_modules` 内且目标文件本身为物理常规文件）。
   - `--isolated` 模式下先加锁、再 fetch `origin/main`、在创建临时工作树和 `pnpm install` 前执行 `check-sync-source`；`--force` 与 `OMNIMUX_ALLOW_UNMERGED_TARGET` 跳过幂等判定，`OMNIMUX_ALLOW_UNMERGED_TARGET` 同样不写入来源记录。
   - `app/dsh-desktop-next/src/managed-profile.ts` 在完整重建 / `upgrade-dev` 时显式跳过复制 `.materialize-source.json`，避免陈旧来源记录跨大版本残留。
3. **协作守卫规范**
   - 更新根 `AGENTS.md` 与 `plugins/README.md`，要求合入后同步与重启使用 `--isolated --wait` 与 `restart dev --wait`，不得将活动锁场景下的同步命令转嫁给用户手动补跑。

## 验证覆盖

- `plugins/scripts/dev-upgrade-lock.test.mjs`：覆盖 JS/Python `--wait` 等待释放、不安全锁立即失败、超时、`.materialize.lock` 竞争排队、`check-sync-source` / `record-sync-source`（相等/祖先跳过、未覆盖插件、产物漂移、`--force`、未合并目标）以及真实本地 git bare remote 并发 `--isolated --wait` 单次物化跳过。
- `plugins/scripts/app-restart.test.mjs`、`plugins/scripts/test-dx-pipeline.mjs`：覆盖 `restartDesktopApp('dev', { waitLockMs })` 与 `omnimux.mjs restart dev --wait`。
- `plugins/scripts/verify-agents-md.test.mjs`、`verify-governance-registry.test.mjs` 与全部 `sync-*.test.mjs` 回归。
- `app/`：`corepack yarn typecheck` 与 `managed-profile` 单元测试。
