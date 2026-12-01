# 修复 macOS 左侧折叠按钮居中对齐与左区统一底色（#520）

## 假设

1. **按钮错位根因**：[sidebar-toggle-topbar.js](plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.js) 与 [conversation-box.js](plugins/plugins/omnimux/src/client/conversation-box.js) 将顶栏折叠钮固定在 `top: 4px; size: 32px`（垂直中心 `y = 20px`），相比 Next 桌面壳 macOS 窗口红绿灯中心（`trafficLightPosition.y = 18`，半径 `6px`，中心 `y = 24px`）及 DSH 原生 `.leadingSeat`（`top: 11px; size: 28px`，中心 `y = 25px`）偏高 `4–5px`；仅在 Next 壳 macOS 窗口态（`html[data-platform="darwin"]` 且非全屏）收敛为 `28×28`、`top: 10px`（垂直中心 `y = 24px`）并将标签栏高度与按钮 `top` 解耦，可在不影响旧桌面壳/全屏/非 macOS 几何及标签条 `41px` 高度的前提下实现三点中轴对齐。
2. **左区色差与蓝雾根因**：[nav-rail.js](plugins/plugins/omnimux/src/client/nav-rail.js) 将 `52px` 导航轨设为不透明 `--dsw-specific-sidebar-fill`，而上游 `.sidebarCol` 在 macOS 下叠加 40% tint 与顶部蓝紫 wash 渐变并透出 `vibrancy: 'sidebar'`，使红绿灯底色横跨实色与灰蓝毛玻璃边界；以宿主 `html[data-next-material]` 为单一真源统一 `#omnimux-nav-rail` 与非抽屉 `.sidebarCol` 的中性色表面（透明态清除 wash 渐变并用中性 `82%` 半透明填充，`off` 与降低透明度态统一实底 `--dsw-specific-sidebar-fill`），可在亮/暗双主题下消除红绿灯背景撕裂并尊重桌面设置页「窗口材质」开关。

## 证伪方式

1. 临时将 `sidebar-toggle-topbar.js` 中 Next 壳 macOS 窗口态开关（`isNextDarwinWindowed` 下的 `TOPBAR_DARWIN_WINDOWED_SIZE_PX` / `TOPBAR_DARWIN_WINDOWED_TOP_PX`）回退为 `32px / 4px`，并将 `nav-rail.js` 中统一左区底色 CSS 规则移除。
2. 运行 `node --test plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js plugins/plugins/omnimux/src/client/nav-rail.e2e.test.js`：预期新增的 Next 壳 macOS 窗口态 `28×28 @ top: 10px`、`41px` 标签栏解耦单测以及暗/亮双主题、双材质（`transparent` / `off`）一致色值 Chromium E2E 断言明确失败。
3. 恢复改动后重新构建并运行全量相关测试与静态门禁，确认全部通过且在 `OmniMux Dev.app` 上实测像素中心对齐与 RGB 均值连续。

## 验收标准

1. **AC-1（Next 壳 macOS 窗口态对齐与全屏/跨平台保持）**：Next 壳 `darwin` 非全屏展开态与折叠态下，注入的折叠钮与新建会话钮计算高度/宽度为 `28px`、`top: 10px`（垂直中心 `y = 24px`），折叠蓝点微缩避让图标；`html[data-fullscreen]`、旧壳兼容标记及 Windows/Web 仍保持 `32×32 @ top: 4px`。
2. **AC-2（共享总线无误伤）**：`PRODUCT_STAGE_CHROME` 中工作台 `tabBar` 高度由独立变量 `--omnimux-topbar-tabbar-height: 41px` 固定，不再被 `--omnimux-topbar-toggle-top: 10px` 拉伸；`toggleCluster` 保持垂直居中；`left: 84px` 防红绿灯误触间距不变。
3. **AC-3（左区统一底色与材质单一真源）**：`html[data-omnimux-nav-rail-active="1"][data-platform="darwin"]` 下，`52px` 导航轨与非抽屉 `.sidebarCol` 清除上游蓝紫 wash 渐变，在 `data-next-material` 为 `transparent`、`off` 及 `prefers-reduced-transparency: reduce` 下均输出完全一致的 `backgroundColor` 与无渐变 `backgroundImage: none`，且亮/暗双主题均与主画布 `--dsw-alias-bg-base` 保持清晰层次差；`[data-sidebar-drawer]` 窄屏抽屉保持独立实底浮层。
4. **AC-4（演示与视觉/交互检查）**：独立高保真 HTML 演示在独立 Chromium 下通过亮/暗双主题、`transparent` / `off` 双材质、展开/折叠双态及 `840px` 窄屏验收后实施产品代码。
5. **AC-5（静态门禁与双端测试）**：`build:all`、`bundle-lock.mjs`、`workspace-check.mjs --check`、`verify-next-shell-selectors.mjs`、`verify-dsw-tokens.mjs`、`verify-fix-regression-test.mjs`、`verify-test-standard-declarations.mjs`、`auto-qa-gate.mjs` 及相关单测/Chromium E2E 全部通过。
6. **AC-6（合入后真机实测）**：PR 合入 `main` 并同步重启 `OmniMux Dev.app` 后，实测左上角按钮 `frame` 为 `28×28` 且与窗口顶缘相距 `10px`（中轴对齐红绿灯），真实鼠标点击可正常收起并再次展开工作区侧边栏，且左轨与侧边栏顶/中区域无蓝灰断层。

## 旧标准变更

以下既有用例随 Next 壳 macOS 窗口态按钮尺寸从 `32×32 @ top: 4px` 收敛为 `28×28 @ top: 10px`（对齐红绿灯中轴与 `.leadingSeat` 标准）及标签条高度变量解耦而更新期望，不削弱安全避让或垂直对齐校检；其余全屏、旧壳及非 macOS 既有标准与新增回归用例继续完整覆盖原核心能力：

- `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js` :: `styles the real panel-host hierarchy without touching hidden or bottom panels`
  - 原断言：校验 `workbench-tabbar` 的 `height` 为 `'calc(var(--omnimux-topbar-toggle-size) + 2 * var(--omnimux-topbar-toggle-top) + 1px)'`。
  - 变更理由：标签条高度已拆分为独立 Token `--omnimux-topbar-tabbar-height`（默认 `41px`），避免 `darwin` 窗口态 `top: 10px` 把工作台标签栏拉高到 `49px`。
  - 新期望证据：断言 `workbench-tabbar` 计算高度为 `'var(--omnimux-topbar-tabbar-height,41px)'`，且补充专项单测验证 `top: 10px` 下标签栏仍稳定为 `41px`。

- `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js` :: `recognizes Next shell html[data-platform="darwin"] without legacy body desktop markers`
  - 原断言：Next 壳 `darwin` 窗口态 `newSessionLeft === 124` 及右缘 `156`。
  - 变更理由：同步适用 Next 壳 macOS 窗口态 `28×28 @ top: 10px` 按钮尺寸，对应位置为 `120px` 与右缘 `148px`。
  - 新期望证据：断言 `newSessionLeft === 120`、`newSessionLeft + windowed.toggleSize === 148`、`toggleTop === 10`，且全屏切换仍与旧态一致。

- `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js` :: `retires the DP-003 header override and keeps official 20px/10px padding with Route B clearance`
  - 原断言：折叠窗口态按固定 `y: 4` 与 `TOPBAR_TOGGLE_SIZE_PX (32)` 校检 `{ x: 124, rightEdge: 156 }` 不与会话标题 `x: 160` 相交。
  - 变更理由：Next 壳窗口态与全屏态已按实测布局返回动态 `chrome.toggleTop` 与 `chrome.toggleSize`（窗口态 `top: 10, size: 28 -> 120..148`；全屏态 `top: 4, size: 32 -> 48..80`）。
  - 新期望证据：使用 `chrome.toggleTop` / `chrome.toggleSize` 校检全部宽度与状态下的双向几何零碰撞，反向证明继续保留全屏错位冲突测试。

- `plugins/plugins/omnimux/src/client/sidebar-toggle-topbar.test.js` :: `computeChromeLayout stations collapsed Home toggle at x=84 on macOS and x=60 on Web, and sets tabPadLeft in business view`
  - 原断言：`macHomeLayout.newSessionLeft === 124`。
  - 变更理由：Next 壳 52px 固定导航轨首页在 macOS 窗口态同样启用 `28×28 @ top: 10px`，故折叠新建会话钮起点为 `84 + 28 + 8 = 120`。
  - 新期望证据：断言 `macHomeLayout.toggleLeft === 84`、`macHomeLayout.newSessionLeft === 120`、`macHomeLayout.toggleSize === 28`、`macHomeLayout.toggleTop === 10`。
