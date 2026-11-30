# OmniMux 首次启动登录引导

## 背景与方案

[桌面 Profile 初始化](../app/dsh-desktop-next/src/profiles.ts)将新 Profile 的桌面设置记为跳过。[主进程](../app/dsh-desktop-next/src/main.ts)支持从桌面设置显式重新打开六页向导。旧的主窗口引导要先点「官方」才提供登录入口，并以 DeepSeek 凭据状态推断 OmniMux 会话。

## 假设

复用同一主窗口续接槽和 [OmniMux 登录弹窗](../plugins/plugins/omnimux/src/client/LoginGate.jsx)。首次打开时展示登录操作，授权由用户主动发起。外部授权成功后沿用现有设置写入。授权弹窗的重试保留本次引导的完成回调。已有模型来源时直接进入工作台。跳过只关闭当前引导。

## 验收标准

- AC-1　使用空白 Profile 普通启动，首屏可直接登录 OmniMux。DeepSeek 凭据状态不影响 OmniMux 登录按钮。已有 OmniMux 会话可以直接继续。
- AC-2　显式打开六页桌面设置，分别完成和跳过，两种情况都按相同条件进入 OmniMux 引导。
- AC-3　打开并取消授权后可重新登录。授权过期后在同一弹窗重试，成功后进入工作台并在重启后保留模型来源。
- AC-4　本地 Agent、自带 API Key、返回和跳过仍可操作。已有渠道的 Profile 不显示引导。覆盖亮色、暗色、授权弹窗与窄视口。

## 证伪方式

回退修复时，新 Profile 首屏找不到登录按钮，已保存 DeepSeek 凭据的桌面续接先显示加载态，授权过期会丢掉引导的完成回调。分别在运行方式、桌面续接和登录弹窗测试中断言这些行为。隔离 Electron 验收使用本机模拟授权服务及实际桌面持久化，正式账号授权另计。
