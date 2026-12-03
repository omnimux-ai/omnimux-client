# Spec: Media Contact Sheet & SHA-256 Visual Notes Cache (P0, #596)

## 问题与目标

当前 Agent 在剪辑前只能读取 `clip_get` 的时间轴文本元数据，或通过 `clip_snapshot` 在素材已经上轨并打开可见编辑器之后抓取预览画面。面对尚未入轨的资产库视频、上游画布产物或会话工作区本地素材，Agent 无法在不污染时间轴的前提下快速感知镜头画面内容、光影变化与节奏；同时 Agent 在一次看片后缺乏按内容持久化的视觉记忆，换工程或重命名后需要重复看片。

本阶段为 `omnimux-clip` 交付两项底层视觉感知与记忆能力：
1. **素材网格拼图（`clip_look_media`）**：复用 Host 既有素材鉴权边界与 Content-Addressed SHA-256 体系，在不要求打开编辑器、不将素材插入时间轴的前提下，使用异步 FFmpeg 将视频等距抽帧并合成为带时间戳水印的高密度 JPEG 拼图网格（Contact Sheet，1 至 12 帧；静态图自动缩放预览），同步返回结构化帧索引与图片附件，并附带已命中的视觉笔记摘要。
2. **SHA-256 视觉笔记缓存（`clip_note_media`）**：将 Agent 对素材的精简画面笔记、标签与可用镜头区间严格按文件字节 `sha256` 存储在 `$DSH_HOME/omnimux/clip/notes/` 下，天然抵抗素材重命名与跨工程复用；原文件字节变更时因摘要变化自动失效，并在 `clip_get(view: "full")` 的 `media[]` 条目与 `clip_look_media` 返回中自动回显。

## 对标研究与取舍

1. **鉴权复用 vs 裸路径直读**：
   - `clip_look_media` 与 `clip_note_media` 与 `clip_edit(import_media)` 共用统一媒体定位选择器（`projectId + mediaId`、`libraryAssetId`、`projectAssetId`、`canvasNodeId`、`motionClipId` 或受工作区目录限制的 `path`/`sourceUrl`），经 Host `workflowMediaUrl` 与 `mediaResolver` 鉴权并流式核验 SHA-256，严禁绕过沙箱直接读取任意宿主机路径。
2. **工具接口收敛（两个正交工具 vs 四五个细碎工具）**：
   - 新增 `clip_look_media` 负责视觉拼图预览，新增 `clip_note_media`（`action: set | get | list | delete`）负责视觉笔记读写检索；与既有 16 个 `clip_*` 工具配合，保持注册表与提示词开销可控。
3. **FFmpeg 异步子进程与水印降级契约**：
   - 统一复用 `src/motion/ffmpegPipe.js` 的异步二进制探测（含 `$HOME/.local/bin` 等标准位置）与 `-protocol_whitelist file,pipe`、`AbortSignal`、`SIGTERM -> SIGKILL` 生命周期管理，Host 主线程零 `spawnSync`；当本机 FFmpeg 缺少 `drawtext` / libfreetype 时优雅降级为无水印拼图并如实回报 `timestampsRendered: false`。

## 假设

1. 当媒体来源经过 `workflowMediaUrl` 或 `mediaResolver.stat/open` 解析并完成流式 SHA-256 摘要校验后：异步 `ffprobe` 与 `ffmpeg`（启用 `-protocol_whitelist file,pipe`）可在受控临时目录提取视频关键帧（可选 `drawtext` 时间戳水印）并合成有效 JPEG 网格拼图，同时正确拒绝纯音频、空文件、非法范围与越界路径。
2. 当视觉笔记严格以 64 位小写十六进制 `sha256` 为文件名分桶持久化在 `$DSH_HOME/omnimux/clip/notes/<ab>/<sha256>.json` 后：同内容素材跨项目或重命名后均可秒级命中缓存并在 `clip_get(view: "full")` 的 `media[]` 项自动呈现 `visualNote`，一旦文件字节变化导致 `sha256` 改变即刻不再误读旧笔记。

## 证伪方式

1. 暂存 `resolveToolMedia.js` 中的工作区越界校验与 `nativeProjectView.js` / `tools.js` 中的 `visualNote` 注入逻辑，仅保留新增回归测试运行：预期越界路径拒绝断言、`clip_get(view: "full")` 返回 `visualNote` 断言与文件内容变更失效断言全部失败。
2. 恢复完整实现并运行真实 FFmpeg 测试：在临时目录使用 FFmpeg 生成 4 秒彩色测试视频，调用 `generateMediaContactSheet` 检查输出 JPEG 魔数（`FF D8`）、真实宽高、列数、时间戳水印渲染标志及单帧抽取逻辑，并通过同源 HTTP `/omnimux-clip/api/media/contact-sheet` 与 `/omnimux-clip/api/media/notes*` 完成端到端读写与鉴权校验。
3. 在隔离工作树跑齐 `build:all`、全包单测、`verify:tools`、`test:agent-tools`、`registry:verify`、`check:boundaries`、`verify:licenses`、`verify:silent-catch` 与 `workspace-check.mjs --check`。

## 验收标准

1. `AC-P0-01` **安全媒体解析**：`resolveAuthorizedMediaFile` 与 `resolveMediaDigestOnly` 支持 `projectId+mediaId`、`libraryAssetId`、`projectAssetId`、`canvasNodeId`、`motionClipId` 及工作区约束 `path`/`sourceUrl`，越界或空/缺失来源明确抛出 `path-denied` 或 `media_missing`。
2. `AC-P0-02` **拼图网格生成与降级**：`clip_look_media` 对视频抽取 1 至 12 帧并合成 1 至 4 列 JPEG 网格图（静态图返回缩放预览），缺失 FFmpeg 返回 `503 ffmpeg-missing`，纯音频返回 `415 unsupported-media`，结果无 `undefined` 字段且自动附带图片附件。
3. `AC-P0-03` **SHA-256 视觉笔记缓存**：`clip_note_media` 支持 `set` / `get` / `list` / `delete`，拒绝非法摘要与路径穿越，写入原子落盘（`0o600`），且内容字节改变后旧笔记不再匹配新摘要。
4. `AC-P0-04` **自动回显与双面一致**：`clip_get(view: "full")` 与 `clip_look_media` 自动附带匹配 `sha256` 的 `visualNote`；HTTP 路由 `/omnimux-clip/api/media/contact-sheet` 与 `/omnimux-clip/api/media/notes*` 与工具层共用同一领域服务与鉴权规则。
5. `AC-P0-05` **全门禁通过**：全仓构建、单测、契约校验与包锁校验通过，且不新增未声明静态测试削弱或静默异常吞没。

## 旧标准变更

因 P0 为 `omnimux-clip` 新增 `clip_look_media` 与 `clip_note_media` 两个 Host 工具，以下三项既有用例的预期注册工具数组按新工具数（16 增至 18）同步扩展，原有工具的全部行为、参数校验与安全守卫完整保留且未削弱；新增工具、FFmpeg 拼图生成与 SHA-256 视觉笔记缓存由 `src/media/mediaNotes.test.js`、`src/media/contactSheet.test.js` 与 `src/tools.test.js` 新增用例独立覆盖：

- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers the thirteen tool names including clip_templates and recipe tools`
- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers tools, prompt and clipEditor seam`
- `plugins/plugins/omnimux-clip/src/tools.test.js` :: `registers the thirteen Clip tools and forwards the Cordis execution identity`
