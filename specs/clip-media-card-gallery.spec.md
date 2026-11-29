# Clip 素材卡片对齐资产库 16:10 展台与竖版完整展示

## 背景

OmniMux Clip（桌面独立工坊与工作流画布共用编辑器，含简易模式与专业模式）的左侧「素材」网格当前存在以下视觉与构图缺陷：

1. 缩略图容器 `.workspace-media-thumbnail` 采用 `16:9` 比例且内部 `<img />` 写死 Tailwind `w-full h-full object-cover`，导致竖版照片（如 9:16 角色封面 `Elf Archer-cover.png`）与竖版视频在横向空间里被严重裁切，上下主体被截断，无法完整辨识画面内容。
2. 网格末尾的「添加媒体」占位卡片在 `AssetsPanel.tsx` 中硬编码了固定高度 `h-[78px]`，当左抽屉随容器缩放变化时，无法与相邻素材卡片的 `16:10` 展台等高对齐。
3. 列表视图小缩略图与兄弟路径 `AssetLibraryPicker`（从 OmniMux 资产库导入弹窗）同样存在 `object-fit: cover` 裁切问题，且在 `AssetLibraryPicker` 中图片未负载独立占位层而使类型图标透叠在透明或竖图背后。
4. `MediaGridView` 虚拟化行高数学仍按 `16:9` 缩略图加单行 `20px` 文件名计算，切换为 `16:10` 展台加去重框双行底栏后若不同步更新行高与列宽阈值，会导致行间重叠或底栏裁切。

经只读源码核查，`media-import-service.ts`、`mediabunny-engine.ts`、`media-bridge.ts` 与 `media-recovery.ts` 在生成缩略图字节时已按原片宽高比生成（竖版输入保持 `naturalHeight > naturalWidth`），裁切完全发生在 UI 展示层与虚拟化网格几何计算层。

## 假设

假设在 `omnimux-clip` 客户端中将素材卡片统一为对齐 `omnimux-assets`（OmniMux 资产库）的「16:10 独立圆角展台 + `object-fit: contain` 等比完整居中 + 去重框双行底栏」规范，并同步更新 `MediaGridView` 虚拟行高、`BinTile`、`AssetsPanel` 列表视图缩略图、`添加媒体` 尾部卡片以及 `AssetLibraryPicker` 兄弟路径后：竖版 9:16 照片与竖版视频能在无横向拉伸、无主体裁切的前提下完整显示，各比例素材（9:16、3:4、1:1、16:9、音频波形、离线占位）与尾部 `添加媒体` 卡片保持严格齐平且所有交互（单选、多选、双击入源监视器、悬停 `+` 一键入轨、拖拽入轨、`...` 上下文菜单）完整可用。

## 证伪方式

以下任一条件成立即推翻上述假设，必须停下修复并重新验证：

1. 真实浏览器运行态 DOM 实测中，9:16 竖版照片在 `AssetsPanel` 或 `AssetLibraryPicker` 内的 `<img>` 计算样式不为 `object-fit: contain`，或渲染宽高比相对 `naturalHeight / naturalWidth` 偏差超过 3%，或上下/左右被父容器裁切出可见边界。
2. 同排相邻素材卡片展台高度与尾部 `添加媒体` 展台高度差超过 2px，或虚拟网格行间出现重叠（下一行 `top < 上一行 bottom`）或底栏被 `overflow: hidden` 截断。
3. 悬停 `+` 快速入轨、拖拽入轨、打开 `...` 下拉菜单、亮暗主题切换、独立工坊/画布入口与简易/专业模式切换中任一路径失败、菜单透底、或新增卡片元数据残留中点分隔符与未映射裸色字面量。

## 目标与设计契约

1. **视觉与排版规范（对齐 `omnimux-assets` 16:10 托盘卡片）**：
   - 去重框底栏：取消整卡外框，展台容器与底栏文字直接分离。
   - 独立 `16:10` 圆角展台：`.workspace-media-thumbnail` 采用 `aspect-ratio: 16 / 10`、`border-radius: 10px`、`background: var(--dsw-alias-bg-module-platform, var(--dsw-alias-bg-layer-2, var(--bg-2)))`，默认内描边 `inset 0 0 0 1px var(--dsw-alias-border-l1, var(--border))`，悬停加深至 `border-l3`，选中或桥接高亮切换为 `inset 0 0 0 2px var(--dsw-alias-brand-primary, var(--accent))`，断链缺失切换为 `inset 0 0 0 2px var(--dsw-alias-state-warn-primary)`。
   - 绝对定位定高内台面：`.clip-media-card-stage` 设 `position: absolute; inset: 0; padding: 6px; display: flex; align-items: center; justify-content: center;`，内部 `<img className="clip-media-card-img">` 设 `max-width: 100%; max-height: 100%; width: auto; height: auto; object-fit: contain; border-radius: 6px;`，避免 Chromium 在 flex 列容器内因高竖图撑高卡片。
   - 右上角浮层（与 `role="button"` 展台同为 `.clip-media-card-tray-wrap` 子节点，避免按钮嵌套）：悬停或聚焦显隐快捷入轨 `+` 按钮（`.clip-media-card-quick-add`）加胶囊类型徽标（`.clip-media-card-badge`：图片 / 视频 / 音频 / RAW）。
   - 分离式双行底栏（`.clip-media-card-body`）：第一行单行省略标题 + `...` 菜单触发器（`.workspace-media-actions`）；第二行 `tabular-nums` 等宽数字元数据（时长 / 分辨率 / 文件大小，使用间距 `gap: 6px`，不使用中点或圆点分隔符）。
   - 尾部「添加媒体」卡片：使用 `.clip-media-add-tray`（`width: 100%; aspect-ratio: 16 / 10; border-radius: 10px; border: 1px dashed var(--dsw-alias-border-l3, var(--border-strong))`），在任何宽度下与素材展台完全等高对齐。
2. **同源适配范围与低摩擦上游维护**：
   - 统一样式置于 vendor 外部独立文件 `plugins/plugins/omnimux-clip/src/client/theme/media-gallery-card.css`，全部选择器限定在 `.openreel-studio-root` 内且零裸色字面量，于 `OpenReelStudioTab.jsx` 与 `ClipStage.jsx` 中严格在 `dsw-map.css` 之后、`simple-mode.css` 之前注入。
   - 同步更新 `MediaGridView.tsx` 行高几何（`PAD_X = 12`、`GAP_X = 10`、`GAP_Y = 14`、`FOOTER_HEIGHT = 46`、`MIN_TILE_WIDTH = 136`）、`BinViews.tsx` 文件夹卡片、`AssetsPanel.tsx` 列表缩略图及 `AssetLibraryPicker.tsx` / `asset-bridge.css`，并更新 `plugins/docs/contracts/openreel-vendor-contract.md`。

## 验收标准

1. **演示先行（HTML Demo）**：交付独立可打开高保真 HTML 演示，展示修改前后（Before vs After）、暗色/亮色主题、窄/宽抽屉列数自适应、所有比例素材与交互状态，并在独立浏览器空间实测截图确认通过。
2. **真机工作树浏览器实测**：在 `ego-browser` 独立任务空间打开工作树实时构建的服务，实测导入 9:16 竖版照片 PNG、9:16 竖版视频 MP4、16:9 横版视频 MP4、1:1 方图 PNG 与 WAV 音频：
   - 竖版照片 `naturalHeight > naturalWidth`，`objectFit === 'contain'`，呈现宽高比与原图偏差小于 3%，上下边界完全落在展台内。
   - 展台盒模型比例接近 `1.6`（`16:10`），尾部 `添加媒体` 展台高度与素材卡片展台高度差不超过 `2px`。
   - 从资产库导入弹窗、剪辑素材栏点击 `+` 一键入轨、打开 `...` 下拉菜单、列表视图切换、画布模式与专业/简易模式均工作正常，亮暗双主题可读且无透明弹窗。
3. **自动回归与门禁**：`media-gallery-card.test.js`（覆盖 `gridMetrics`、样式作用域、token 规范、禁止 `object-cover` 与 `h-[78px]`、禁止中点符号）与 `media-gallery-card.e2e.test.js`（校验编译产物 `lib/client.js` 中 CSS 注入顺序与完整规则且通过双向证伪），随同全量工作区校验与门禁全绿。
