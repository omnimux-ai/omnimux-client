# 导入本地音视频时异步探测真实时长（#1593）

## 假设

此前 `mediaSourceResolver.ts` 在导入本地视频或音频（`resolveLocalPathSource`）以及未记录正数时长的项目文件（`resolveWorkspaceProjectFile`）时从不调用 `ffprobe`，导致 `durationSec` 恒为 `null`；`localFileRoutes.ts` 的探测接口亦不返回时长。新增基于 `execFile`（`shell: false`、5 秒超时、64 KiB 缓冲上限、参数 `--` 隔离）与 `resolveWorkflowFfmpegCandidatesAsync('ffprobe', ...)` 的异步探测模块 `probeMediaDuration.ts`：在 `mediaSourceResolver.ts` 对 `video`/`audio` 自动探测（项目文件已有正数时长则跳过），在 `/api/local-file/probe` 通过显式 `includeDuration: true` 按需开启以避免拖慢画布启动，且不阻塞 Host 线程、不伪造 `0` 时长（含亚 0.5ms 舍入为 `0` 的情况）。

## 证伪方式

1. 对 `probeMediaDuration` 注入桩 `execFileFn` 与候选路径，验证 `shell: false`、超时与缓冲上限、`ENOENT` 回退下一个候选、非法/零/负/`N/A` 输出与缺 `ffprobe` 时均返回 `durationSec: null` 而非 `0`。
2. 对 `resolveMediaSource` 和 `localFileRoutes` 的 `/api/local-file/probe` 导入 MP4 与 PNG，验证视频回填四舍五入的 `durationSec`、图片不触发探测、探测失败不阻断导入且保持 `durationSec: null`。
3. 临时跳过 `mediaSourceResolver.ts` 的探测分支后重跑 `probeMediaDuration.test.mjs`，验证退出码非 0。

## 回归验证

- 输入范围：含合法时长、多行/`N/A`/0/负数/`NaN` 输出、`ENOENT` 候选回退、空候选列表、含 `\0` 非法路径的 `probeMediaDuration` 调用，以及 MP4/PNG 在 `resolveMediaSource` 与 `/api/local-file/probe` 的导入与探测路径（含探测失败回退为 `null`）。
- 性质：必须异步调用 `execFile` 且强制 `shell: false`、5000 ms 超时与 64 KiB `maxBuffer`；仅对 `video`/`audio` 触发探测；合法正时长四舍五入保留 3 位小数，失败/异常一律返回 `null` 而非 `0` 且不中断导入。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/media/probeMediaDuration.test.mjs`
- 撤回后失败：在 `plugins/plugins/omnimux-workflow` 目录下临时将 `src/workflow/agent/mediaSourceResolver.ts` 中 `if (materialType === 'video' || materialType === 'audio') {` 改为 `if (false) {`，运行 `node --import ./test-setup.mjs --test src/workflow/media/probeMediaDuration.test.mjs` 退出码 `1`；同样临时将 `src/workflow/routes/localFileRoutes.ts` 中 `const isTimedMedia = includeDuration` 改为 `const isTimedMedia = true`，同一测试退出码 `1`。
- 恢复后通过：恢复上述判断后在同一目录运行 `probeMediaDuration.test.mjs`、`mediaSourceResolver.test.mjs` 与 `localFileRoutes.test.mjs` 退出码 `0`（19/19 通过），且 `omnimux-workflow` 的 `typecheck` 与 `build` 通过。
