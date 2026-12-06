# 桌面 Host 按需加载媒体工具

## 假设

在已登录的隔离 Profile 上重启 macOS arm64 安装包，端到端从进程创建量到侧栏「更多」菜单可见。5 次诊断的中位数为 4.83 秒，其中 Host 插件加载和初始化等待为 1.07 秒。移除整段等待时，端到端理论下限为 3.76 秒，约 1.28 倍。

Clip 在注册工具时导入约 4.1 MiB 的无界面编辑模块。打包版 Electron 的 8 次独立导入中位数为 98 毫秒。视频插件初始化同步探测 FFmpeg 和 FFprobe，两次实测合计分别为 53 和 46 毫秒。以 4.83 秒估算，这两项全部从关键路径移除的理论收益约为 1.03 倍，实际收益取决于插件重叠执行和其他启动阶段。

将剪辑引擎留到首次无界面编辑，将二进制探测留到首次视频处理。服务与工具仍在原生命周期内注册，首次调用继续使用原有的校验、取消和重试语义。[DSH 插件生命周期](https://deepseek-harness.github.io/deepseek-harness/en/develop/framework/index.html)

## 证伪方式

- Clip 工具注册和读取已有项目时未加载无界面编辑引擎。第一次无界面编辑加载引擎并保存可重新读取的结果。
- 视频服务注册时不运行 FFmpeg 或 FFprobe。首次处理发现缺失后，安装二进制可重试，并发请求共享探测，卸载取消探测和排队的处理。
- 原版和候选版在相同 macOS arm64 机器上用同一模拟网关、同一已登录工作负载完成 20 对完整重启，交替运行顺序。比较端到端 P50、P90、启动期间峰值与可操作后 10 秒的进程树 RSS。只有端到端与配对统计支持稳定收益时才合入。

## 旧标准变更

- `plugins/plugins/omnimux-video/src/engine/ux-overhaul-video.test.js` :: `plugin entry re-probes ffmpeg asynchronously once via single-flight when startup binary was missing`
  原用例验证缺失时返回错误、补装后并发调用共享一次探测。新用例保留这些断言，并在视频服务注册前预置可执行的 FFmpeg，用日志证实注册阶段未发起探测，首次请求确实探测，补装 FFprobe 后才恢复。旧实现会因启动时已写入探测日志而失败。
