# 首启引导期间隐藏固定导航

## 现状与方案

用户反馈「运行方式」引导左缘露出首页、项目等导航图标。安装包和当前主分支共享固定轨的渲染样式。导航在引导开始时已经设置 `hidden` 并清除工作台偏移，固定轨自身的 `display: flex` 仍覆盖浏览器对 `hidden` 的默认样式，子按钮继续绘制到宽度为零的轨道之外。沿用现有引导状态，在固定轨样式中明确落实 `hidden`。 [固定导航](../plugins/plugins/omnimux/src/client/nav-rail.js) [HTML hidden 的样式行为](https://developer.mozilla.org/en-US/docs/Web/HTML/Reference/Global_attributes/hidden)

## 验收

- AC-1　空白 Profile 打开 OmniMux 引导，导航从画面、连续键盘焦点和点击区域消失。引导占满窗口，保留系统窗口控件。亮色、暗色及 390px 窄视口都验证。
- AC-2　本地 Agent、API Key 与登录弹窗共用相同的隐藏状态。关闭授权弹窗回到引导时继续隐藏。
- AC-3　跳过或完成引导后，同一窗口恢复工作台导航和边距。显式六页设置续接到 OmniMux 时采用相同规则。

## 回归

扩展固定轨真实 Chromium 用例，使用生产样式和现有状态逻辑。记录首次挂载与引导退出的实际尺寸、指针命中及焦点。旧实现应在 `hidden` 已设置时仍测出 `display: flex`；修复后测出 `display: none`、零导航尺寸和正常的工作台恢复。用隔离 macOS Electron 补验真实引导的切换与授权。
