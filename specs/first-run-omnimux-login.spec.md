# OmniMux 首次启动登录引导

## 背景与方案

[桌面 Profile 初始化](../app/dsh-desktop-next/src/profiles.ts)将新 Profile 的桌面设置记为跳过。[主进程](../app/dsh-desktop-next/src/main.ts)支持从桌面设置显式重新打开六页向导。旧的主窗口引导要先点「官方」才提供登录入口，并以 DeepSeek 凭据状态推断 OmniMux 会话。

## 假设

复用同一主窗口续接槽和 [OmniMux 登录弹窗](../plugins/plugins/omnimux/src/client/LoginGate.jsx)。首次打开时展示登录操作，授权由用户主动发起。外部授权成功后沿用现有设置写入。授权弹窗的重试保留本次引导的完成回调。已有模型来源时直接进入工作台。跳过只关闭当前引导。

## 验收标准

- AC-1　使用空白 Profile 普通启动，首屏可直接登录 OmniMux。DeepSeek 凭据状态不影响 OmniMux 登录按钮。已有 OmniMux 会话可以直接继续。
- AC-2　显式打开六页桌面设置，分别完成和跳过，两种情况都按相同条件进入 OmniMux 引导。
- AC-3　打开并取消授权后可重新登录。状态请求超时后可进入登录弹窗，授权过期后可在同一弹窗重试。只接受当前授权的回执。成功后进入工作台并在重启后保留模型来源。
- AC-4　本地 Agent、自带 API Key、返回和跳过仍可操作。已保存场景渠道的 Profile 直接进入工作台，按 schema 补齐的默认渠道仍显示引导。桌面续接标记写入异常时报告错误并允许继续。覆盖亮色、暗色、授权弹窗与窄视口。

## 证伪方式

回退修复时，新 Profile 首屏找不到登录按钮，已保存 DeepSeek 凭据的桌面续接先显示加载态，授权过期会丢掉引导的完成回调。分别在运行方式、桌面续接和登录弹窗测试中断言这些行为。保留慢轮询时验证只有一个在途请求，重试时注入旧回执验证新轮次仍在等待。模拟状态请求挂起后检查请求终止和再次读取。隔离 Electron 验收使用本机模拟授权服务及实际桌面持久化，正式账号授权另计。

## 旧标准变更

- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs` :: `hides for every configured channel and renders the fresh-install page`
- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs` :: `official signed-out and signed-in actions write runtimeMode and close the page`
- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.behavior.test.mjs` :: `a failed runtime mode write keeps the page and shows the error`
  - 原断言通过「官方」卡片和 DeepSeek 凭据夹具到达官方操作。首屏直接提供登录，OmniMux 状态路由决定已登录提示。新回归覆盖首屏、已有会话、授权取消和成功落盘，以及写入失败时继续显示引导。已有模型来源仍绕过引导。
- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.test.js` :: `skips for every configured channel and shows the page for a fresh install`
  - 原断言只匹配解析后的设置。更新断言覆盖原始用户设置，行为用例区分预填默认渠道与用户已保存的场景渠道。
- `plugins/plugins/omnimux/src/client/NativeRuntimeSetup.test.js` :: `skip is local only and never writes runtimeMode`
  - 原断言包含三卡布局的 CSS 类。首屏改为登录操作和两个补充入口。静态检查匹配当前布局，行为用例继续断言跳过不写运行方式。
