# 按需初始化 Clip 编辑器界面

## 假设

已登录的 macOS arm64 隔离 Profile 使用本地脚本网关。基线为 `6e8c4175`，从创建桌面进程到「更多」菜单可见的已记录中位数为 4.88 秒。5 次复跑的中位数是 4.77 秒。5 次细分诊断中，Host 鉴权完成到按钮命中为 1.09 秒，其中客户端插件批次预取约 290 毫秒，随后到按钮命中约 779 毫秒。

`omnimux-clip` 的客户端工厂同步求值中位数为 324 毫秒，是这一段最大可独立归因的模块执行。逐样本扣除它，诊断端到端中位数从 4.708 秒降到约 4.391 秒，理论上约 1.072 倍。估计只覆盖已经测出的求值，网络传输继续单独测量。

剪辑菜单、工作台标签、画布桥和命令通道仍直接注册。两个剪辑入口复用同一个延迟初始化的编辑器界面，首次渲染沿用已有打开状态与错误边界。插件现有构建链将界面留在同一个客户端包内，首次进入剪辑时求值。验收单独检查首次进入剪辑和端到端启动。[DSH 客户端模块](https://deepseek-harness.github.io/deepseek-harness/en/reference/subsystems/client-modules.html)

## 证伪方式

- 在真实安装包测到「更多」可点击，且无需执行 Clip 编辑器界面模块。
- 从「更多」打开剪辑工作台，创建项目进入编辑器，返回首页再打开同一项目。验证状态、界面和错误边界。覆盖画布入口的现有回归。
- 按原负载与同一终点完成 20 对交替顺序完整重启。记录端到端 P50、P90、启动期峰值和可操作 10 秒后的 RSS。仅在配对证据支持稳定收益且产品功能走通时合入。

## 旧标准变更

- `plugins/plugins/omnimux-clip/src/client/ux-overhaul-clip.test.js` :: `ClipStage exports ClipErrorBoundary with theme tokens and OpenReelStudioTab wraps OpenReelApp`

原断言要求工作台在 `ClipErrorBoundary` 内直接渲染 `OpenReelApp`。两个入口现在通过同一个组件延迟初始化界面，测试检查画布和工作台分别保留错误边界，并检查共享组件使用 `lazy` 和 `Suspense` 加载编辑器。
