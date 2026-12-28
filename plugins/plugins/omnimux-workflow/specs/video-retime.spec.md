# 视频变速慢放（`video-retime`）规范

## 目标与边界

在无限画布视频节点工具栏中接入已有的本地 `omnimux-video` `video_retime` 能力，提供 0.25x 至 4x 倍速预设与自定义微调、平滑补帧与标准抽帧模式切换、音频同步变速开关，以及基于真实媒体元数据的时长与帧数上限预检。

- 仅改动 `plugins/plugins/omnimux-workflow`，不修改 `plugins/plugins/omnimux-video`（避免抬升视频插件上下文预算）。
- 仅处理工作区、项目绑定目录或插件媒体目录内的本地视频文件；拒绝远程 URL、路径穿越和逃逸符号链接。
- 不原地修改源视频节点，始终新建下游导入视频节点并保留血缘连线；支持失败就地重试和刷新后失联自愈。

## 假设

1. 宿主运行环境提供 `videoProcess` seam，且包含 `media_metadata` 与 `video_retime` 两项能力。
2. `video_retime` 接收 `targetDurationSeconds`、`mode`、`bookend`、`maxSpeedup`、`maxSlowdown`、`keepAudio`，默认 `maxSpeedup = 3.0`、`maxSlowdown = 1.25` 且 `keepAudio = false`，且在未传 `bookend: true` 时加速可能回退为裁切模式（`trimmed`）。
3. 宿主路由先通过 `media_metadata` 读取真实时长与帧率，再按 `targetDurationSeconds = sourceDurationSeconds / speed` 计算目标时长，并显式传递 `bookend: true`、`maxSpeedup: Math.min(8, Math.max(3, Math.ceil(speed)))`、`maxSlowdown: Math.min(4, Math.max(1.25, Math.ceil(1 / speed)))` 与 `keepAudio`，可以完整覆盖 `0.25x` 至 `4x` 档位而不会被默认上下限截断。

## 证伪方式

- 在 `videoRetimeContract.test.mjs` 中验证 1x 无效操作被拒绝、0.25x/4x 边界合法、超 600s 或超 18000 帧或低于 0.05s 被阻断。
- 在 `videoRetime.test.mjs` 中验证跨来源写请求返回 403、远程链接和目录穿越被拒绝、服务层确实调用 `media_metadata` 后再调用 `video_retime` 且显式携带 `bookend: true`、防截断 `maxSlowdown/maxSpeedup` 与 `keepAudio`、失败时临时目录被清理；若环境含 FFmpeg 则真实运行 `video_retime` 校验输出时长与倍速一致。
- 在 `VideoRetimeModal.test.mjs` 中验证亮/暗与窄屏 CSS 契约、倍速切换自动联动补帧/抽帧模式、超限禁用提交按钮、Escape 关闭与确认载荷。
- 在真实浏览器 Dev 画布中导入实拍/生成的短 MP4，执行 0.5x 慢放后校验新生成的下游 MP4 文件实际时长约为源视频的 2 倍。

## 开源对标与方案决策

对比常见本地视频变速方案与仓内既有能力：

- 直接调用云端生成式插帧接口需要外部计费、网络依赖且延迟高，不符合本任务“优先复用现有本地能力且无额外云端依赖”的目标。
- 浏览器前端 WebCodecs/Canvas 逐帧重编码在长视频和高分辨率下容易卡死主线程且音频变速保调困难。
- 选用仓内已有的本地 `omnimux-video` `video_retime`（基于 FFmpeg `setpts`、`minterpolate`/`tblend` 平滑补帧与 `atempo` 链式音频变速）：零云端成本、零 GPU 硬依赖、支持音频同步变速，并由宿主路由补齐权威元数据探测和防截断参数。

## 旧标准变更

- `TOOLBAR_DERIVED_ACTION_REGISTRY` 登记数量由 `20` 变更为 `21`，新增视频派生操作 `video-retime`（`origin: 'video_retime'`）。同步更新 `toolbarDerivedTaskContract.ts` 与 `toolbarDerivedTaskContract.test.mjs`。
- `VIDEO_LINEAGE_ORIGINS` 与 `ACTIVE_VIDEO_LINEAGE_MATERIAL_TYPES` 新增 `'video_retime': 'video'`。
