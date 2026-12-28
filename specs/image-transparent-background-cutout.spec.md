# 图片透明背景参数透传与智能抠图入口（`background` / `remove_background`）

关联工单：#1390

## 假设

1. 媒体中枢（`omnimux`）的目录契约、提交守卫与底层适配器已经完整支持图片 `background`（`opaque` / `transparent`）参数，但工作流插件（`omnimux-workflow`）在共享类型、参数校验投影、接缝客户端、执行器以及画布图片参数面板中均未放开该字段。
2. 放开 `background` 并在图片参数浮层中仅当当前模型与操作声明 ≥2 个可选值时渲染「背景」（固定单值 `opaque` 如部分只支持不透明背景的线路按界面减法规则隐藏），仅在选中 `transparent` 时在触发条显示「透明背景」，即可在零额外云端成本与零硬编码模型 ID 的前提下打通透明背景生成与编辑。
3. 在图片节点工具栏「更多」菜单中新增「智能抠图」（`remove_background`），动态筛选实时目录中在 `image_to_image` / `multi_reference` 操作（且官方可用线路未被约束禁用）上支持 `background: 'transparent'` 的模型，创建携带透明背景参数的未提交下游图片生成节点，遵循「先配置后运行」，不会在确认时自动发起付费云端调用。
4. 网关侧另一路专用图片高清放大模型的契约重分类不属于客户端仓范围；客户端 `imageUpscaleContract.ts` 已按实时目录动态读取 `image_upscale` 操作，待网关侧修正契约分类后自动生效。

## 证伪方式

1. 若 `omnimuxGateway.submit` 或 `materialGatewayExecutor` 仍丢弃 `background`，或未在不支持 `background` 的操作（含 `image_upscale`）上剥离该字段，则端到端透传与边界安全假设被证伪。
2. 若固定仅声明 `opaque` 的模型仍在 `ImageParamPopover` 中渲染单选「背景」控件，或被 `listImageCutoutModels` 错误列出，则界面减法与能力筛选假设被证伪。
3. 若某模型仅在 `text_to_image` 声明 `background` 而 `image_to_image` 未声明，画布切到 `image_to_image` 时仍继承了 `background`，则操作级参数隔离假设被证伪。
4. 若工作树浏览器实测在暗色/浅色主题与 `390px` 窄屏存在裁切、重叠、溢出，或确认创建抠图节点后下游节点未连接源图、不是未提交状态或缺少 `background: 'transparent'`，则交互与规划假设被证伪。

## 开源对标与方案决策

- 决策级别：L1-Incremental
- 决策类型：feature
- 决策边界：仅修改 `omnimux-workflow` 及其测试与规格文档；复用现有 `omnimux` 媒体中枢 `background` 契约与 `omnimux-workflow` 现有 `ImageUpscaleModal` / `CfgPopoverShell` 组件体系；不硬编码模型 ID、不修改内置价格文件、不引入第三方抠图依赖。
- 复用依据：
  - 本仓 `plugins/plugins/omnimux/src/catalog/contract/submit-guard/{map-contract.js,map.js,normalize.js,guard.js}` 与 `src/media/{mount.js,execute.js,candidate-dispatch.js,direct-http.js}` 已完整承载并校验 `background` 参数。
  - 本仓 `plugins/plugins/omnimux-workflow/src/shared/imageTools/imageUpscaleContract.ts` 与 `canvas/editor/components/ImageTools/ImageUpscaleModal.tsx` 已验证「实时目录筛选 + 不透明 L2 弹窗 + 先配置后运行下游节点」模式。
- 不采用及原因：不在 `omnimux-workflow` 中另起本地重度抠图模型（如 BiRefNet/RMBG）或外部付费 API；不把 `background` 写死为某几个特定模型 ID；不强行在客户端伪造缺失的 `image_upscale` 目录分类。
- 备选方案与权衡：仅放开参数浮层开关而不加「智能抠图」工具栏入口会导致用户难以发现透明背景抠图路径；两者同 PR 落地可共用同一条 `background` 透传链路，改动范围收敛且零冗余依赖。

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/canvas/editor/components/MaterialNode/ConfigPanel/cfg/summaryCollapse.test.mjs` :: `图像折叠顺序锁定为 mode → quality → ratio → resolution`
  - 原断言：`assert.deepEqual([...IMAGE_COLLAPSE_ORDER], ['mode', 'quality', 'ratio', 'resolution'])`。
  - 必须改的理由：图像摘要触发条新增可选 `background` 槽位（仅在 `transparent` 时展示「透明背景」），窄宽度下应先于 `quality`、`ratio` 与 `resolution` 折叠。
  - 新期望证据：更新断言为 `['mode', 'background', 'quality', 'ratio', 'resolution']`，并新增用例验证存在 `background` 槽位时先于 `quality`、`ratio` 与 `resolution` 折叠（现有夹具用例已覆盖缺省 `background` 槽位）。
