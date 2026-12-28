# 图片透明背景参数透传与智能抠图入口（`background` / `remove_background`）

关联工单：#1390、#1398

## 假设

1. 媒体中枢（`omnimux`）的目录契约、提交守卫与底层适配器已经完整支持图片 `background`（`opaque` / `transparent`）参数，但工作流插件（`omnimux-workflow`）在共享类型、参数校验投影、接缝客户端、执行器以及画布图片参数面板中均未放开该字段。
2. 放开 `background` 并在图片参数浮层中仅当当前模型与操作声明 ≥2 个可选值时渲染「背景」（固定单值 `opaque` 如部分只支持不透明背景的线路按界面减法规则隐藏），仅在选中 `transparent` 时在触发条显示「透明背景」，即可在零额外云端成本与零硬编码模型 ID 的前提下打通透明背景生成与编辑。
3. 在图片节点工具栏「更多」菜单中新增「智能抠图」（`remove_background`），动态筛选实时目录中在 `image_to_image` / `multi_reference` 操作（合并模型级与操作级参数并保持 `background` 操作级隔离，且官方可用线路未被约束禁用或与声明选项无交集）上支持 `background: 'transparent'` **且**输出契约支持透明通道格式（显式 `outputFormat` 含 `png`/`webp`，`fixed` 与 `only` 须与声明选项精确匹配；或无 `outputFormat` 参数但 `output.allowedMimes` 剥离 MIME 参数后仅含 `image/png` / `image/webp`）的模型，剥离非透明格式（如 `jpeg`/`jpg`），在同一模型的官方线路与编辑操作间优先选择支持无损 `png` 的组合，并按「无损 `png` 优先 > `image_to_image` 优先于 `multi_reference` > 显式 `outputFormat` 优先于隐式 `allowedMimes` > 更高分辨率档位（`K` 按 `1024` 换算并兼容 `x`/`×`） > 目录原始顺序」稳定排序；确认时创建携带透明背景参数的未提交下游图片生成节点，遵循「先配置后运行」，不会在确认时自动发起付费云端调用。
4. 网关侧另一路专用图片高清放大模型的契约重分类不属于客户端仓范围；客户端 `imageUpscaleContract.ts` 已按实时目录动态读取 `image_upscale` 操作，待网关侧修正契约分类后自动生效。

## 证伪方式

1. 若 `omnimuxGateway.submit` 或 `materialGatewayExecutor` 仍丢弃 `background`，或未在不支持 `background` 的操作（含 `image_upscale`）上剥离该字段，则端到端透传与边界安全假设被证伪。
2. 若固定仅声明 `opaque` 的模型仍在 `ImageParamPopover` 中渲染单选「背景」控件，或未声明透明输出格式（或渠道约束禁用透明输出格式）的模型仍被 `listImageCutoutModels` 列出，或 `outputFormatOptions` 仍暴露 `jpeg`/`jpg`，或无损 `png` 模型未排在 `webp`-only / 隐式 MIME / `multi_reference` 模型之前，则界面减法与能力筛选假设被证伪。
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

## 回归验证

### 智能抠图透明格式过滤与模型排序

- 输入范围：声明 `background: transparent` 的 `image_to_image` / `multi_reference` 实时目录模型样本，覆盖无 `outputFormat` 且无 `allowedMimes`、混合 MIME（含 `image/jpeg` / `image/bmp`）、带分号参数 MIME、仅 `jpeg`/`jpg`、`png`+`jpeg`、`webp`+`jpeg`、纯 `image/png` 隐式 MIME、模型级参数与操作级 `background` 隔离合并、参数级与渠道组级 `outputFormat` 约束（`fixed`、`only` 精确匹配、大小写不匹配、空数组、非字符串、`supported: false`、与声明选项无交集）、多渠道组与多操作间优先选择无损 `png` 组合，以及不同分辨率档位（含 `x`/`×`）组合。
- 性质：仅列出官方可用线路支持透明背景且输出契约支持透明通道格式（`png` / `webp`）的编辑模型；`outputFormatOptions` 与校验器剔除/拒绝 `jpeg`/`jpg` 及不满足精确匹配的约束值；同一模型优先保留无损 `png` 的官方线路与编辑操作；排序固定为无损 `png` 优先、`image_to_image` 优先于 `multi_reference`、显式 `outputFormat` 优先于隐式 `allowedMimes`、最高分辨率档位降序、同分保持目录原始顺序。
- 属性用例：`plugins/plugins/omnimux-workflow/src/shared/imageTools/imageCutoutContract.test.mjs`
- 撤回后失败：在隔离临时目录仅将 `imageCutoutContract.ts` 恢复为修复前基准提交 `2d59d2616` 版本并运行 `node --test plugins/plugins/omnimux-workflow/src/shared/imageTools/imageCutoutContract.test.mjs`，退出码 1，`pass 2 / fail 6`：保留了 `['jpeg', 'png']`、放行了 `model-no-format-no-mimes` / `model-mixed-mimes-no-format` / `model-jpeg-only`、选中了被限制的 `group-jpeg-only`、未拒绝无交集/不匹配约束且未合并模型级参数或优先选择无损 `png` 组合、返回了未排序列表 `['webp-only', 'png-multiref-explicit', 'png-i2i-implicit', 'png-i2i-explicit-1k', 'png-i2i-explicit-8k-a', 'png-i2i-explicit-8k-b']`，且 `validateImageCutoutSelection` 对 `jpeg` 返回了 `ok: true`。
- 恢复后通过：恢复修复后的 `imageCutoutContract.ts` 后运行同一命令与同一夹具，`pass 8 / fail 0 / skipped 0`，退出码为 0。

## 兄弟路径排查

- `ImageCutoutModal.tsx`：消费 `listImageCutoutModels(catalog)`，延迟目录加载后自动选中排序首位的无损 `png` 模型且不再渲染 `jpeg` 选项（由 `ImageCutoutModal.test.mjs` 同步覆盖）。
- `ImageParamPopover` / `imageParamAdapter.ts`：节点参数面板属于通用手动配置入口，仍按目录契约原样展示 `background` 与 `outputFormat`，不受智能抠图专用透明格式过滤影响。
