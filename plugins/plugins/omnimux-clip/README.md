# omnimux-clip

「视频剪辑」使用 OpenReel v1.0.0 三栏工作区和 WebCodecs。独立入口是 `omnimux-clip:studio`，按会话隔离并支持同会话多工程 Tab（按 `projectId` 去重，顶栏和空态提供 `本会话` / `全部` 非模态切换器；受管模式停用全局 `openreel-autosave` 跨会话恢复）。从视频合成节点打开时，剪辑 Portal 绑定打开它的会话与工作区、节点、工程三项；切到同工作区的其他会话时对方回到干净画布态，切回原会话恢复剪辑视图。Host 保存原生工程（独立工程记录可选 `ownerSessionId`，与画布 `binding` 互斥），兼容读取已保存的旧时间轴和原生 UUID 工程。[上游引入契约](../../docs/contracts/openreel-vendor-contract.md)

Agent 可用 `clip_list` 查档（带可信会话时默认 `scope: "session"`，传 `scope: "all"` 查全部及历史未归属工程），`clip_create` 创建绑定当前会话 `ownerSessionId` 的独立空工程，`clip_get` 读取当前可见工程或按 ID 读取保存版本（含可选 `draftId`），`clip_diagnostics` 检查 Host 保存版本，`clip_templates` 查询内置与资产库模板及调色风格（`kind: "look"`），`clip_look_media` 生成素材网格拼图，`clip_note_media` 读写 SHA-256 视觉笔记，`clip_analyze` 执行台本、节拍、高光、素材索引、检索、确定性粗剪规划（`plan`）与优化建议（`improve`）。对可见编辑器或无活跃租约的已存盘工程用 `clip_edit` 执行整批剪辑或影子草稿暂存（`draft: stage/inspect/commit/discard`，其他会话持活租约时返回 `EDITOR_LEASE_ACTIVE`），用 `clip_view` 控制播放或选段，用 `clip_snapshot` 读取真实合成帧。指定入口用 `clip_open`（目标会话在后台或传 `presentation: "background"` 时静默排队并返回 `status: "queued", visible: false`，不抢前台焦点）。`clip_recipes` 读取、列出或校验资产库里的复刻配方，`clip_recipe_save` 新建配方或凭 etag 更新，`clip_recipe_export` 与顶栏「存为配方」可从工程时间轴反向导出配方，`clip_recipe_batch` 与资产库「批量套拍」可按同一配方与多个商品顺序生成独立工程队列，`clip_motion_clip` 可在断网无头沙箱渲染 HTML/GSAP/Three.js 代码动效分镜并通过 `motionClipId` 原地导入或热替换（详见 [Clip Motion Code](skills/clip-motion-code/SKILL.md)），合计注册 18 个工具，以上资产与渲染接口均不需要可见编辑器，配方格式见 [Clip Recreate](skills/clip-recreate/SKILL.md#复刻配方可复用的-motionspec)。实时操作在无窗口或目标不可见时报告领域错误。

在独立剪辑或画布 Portal 的顶栏点击「AI 剪辑」，可展开并聚焦主对话。输入框上方显示当前工程、版本、播放头和选段，再次点击更新同一枚芯片。草稿保持原文，由用户手动发送。[顶栏与主对话](../../docs/contracts/clip-live-control.md#阶段-3-顶栏与主对话)

媒体面板的「导入」菜单包含本地文件、资产库和画布生成入口。面板足够宽时，搜索栏下方和空素材池也提供两个素材快捷入口。在资产库可按名称和类型查找并多选视频、图片和音频，已入池的文件会标记。导入进度和单项重试显示在素材池内。时间轴为空时，导入的首个视频会按自身分辨率放到时间轴起点。

点击「去画布生成」时，Clip 确认当前草稿的本地存储和 Host 保存后再交接。画布剪辑会回到原合成节点，连入新素材后点击「返回继续剪辑」。重新连入同一份文件时复用原素材。读取失败时可继续剪辑，在媒体面板重试该项，或重开同一个节点恢复导入。独立剪辑进入本会话已有的画布，从顶部入口勾选已完成的素材后返回原工程，也可直接取消并返回。保存受阻时保留原草稿供恢复。

实时 `clip_get` 返回 `revision` 和 `revisionEpoch`，编辑时将两者绑定到同一工程和窗口。用户明确要求成片时，用 `clip_export` 并传 `confirm: true`。画布手工与 Agent 导出共享 Host 的导出世代和任务顺序，各自保存独立版本 MP4。画布按原节点绑定回写较新的成片。手工取消会中止上传并通知 Host，退出剪辑后已预约的任务可继续。成片落盘和画布提交分别以 `fileSaved` 和 `canvasCommitted` 为准。[剪辑契约](../../docs/contracts/clip-live-control.md) | [工具清单](../../docs/contracts/plugin-agent-tools-inventory.md#37-omnimux-clipopenreel-视频剪辑) | [Clip Craft](skills/clip-craft/SKILL.md)

## 身份

| 项 | 值 |
|---|---|
| id | `omnimux-clip` |
| tier | `tier-1-app` |
| storage | `$DSH_HOME/omnimux/clip/{projects,exports,snapshots,blobs,motion,notes,index,tmp}/` |
| HTTP | `/omnimux-clip/api` |

## 本地验证

从仓库根目录运行以下命令。

```sh
corepack pnpm install --frozen-lockfile
corepack pnpm --dir plugins run build:all
corepack pnpm --filter omnimux-clip test
node --test plugins/plugins/omnimux-clip/tests/e2e/*.e2e.test.js
node --test plugins/plugins/omnimux-clip/tests/e2e/editor-dialogs.e2e.test.mjs
node scripts/workspace-check.mjs --check
```

Clip 的默认 `test` 覆盖手工与 Agent 混合导出，以及顶栏到主对话的上下文桥。工作树浏览器验收使用候选构建，覆盖亮暗主题、展开菜单、窄屏、语言切换、旧工程、首个视频上轨和画布导出。涉及画布、工作台和工具注册时，按[剪辑契约](../../docs/contracts/clip-live-control.md#阶段-2-实现)运行对应测试。真实编辑、截帧和 MP4 播放在隔离运行环境验证。合入后由桌面端同步 Dev 并复核运行版本。[插件开发与交付](../../README.md#本地开发与交付)
