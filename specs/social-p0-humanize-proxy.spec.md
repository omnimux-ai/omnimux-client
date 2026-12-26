# 社媒运营插件：浏览器行为拟人交互、智能代理批量导入与配置/并发可靠性修复

关联工单：`#1238`

## 假设

1. 将浏览器隔离会话内的低层点击、滚屏与输入操作抽象为零依赖纯数学行为模块（支持 `human` 与 `fast` 双模式并允许注入确定性随机数），在不破坏现有零 `Runtime.enable` 隐身不变量和单测速度的前提下，能够消除固定死中心坐标点击与零延迟瞬移特征。
2. 提供零依赖多格式代理智能解析器并在后端 `parse_proxies` / `import_proxies` 中执行密码脱敏与批内/存量查重，能够显著降低多账号代理录入错误，同时避免重复代理行导致多账号撞 IP。
3. 在 `getRuntimeStatus().config` 补全 `publishUploadTimeoutSeconds`（及 `iphoneControlPath`、`defaultDeviceDriverBackend`），并为账号账本与配置存储补齐同进程串行写队列，可以消除保存上传超时后界面回弹及并发更新丢写问题。

## 证伪方式

1. 若 `cdp-humanize.test.js` 中随机采样命中点越出安全内边距、轨迹末点偏离目标或 `cdp-session.js` 发出 `Runtime.enable` 调用，则拟人引擎假设不成立。
2. 若 `proxy-parser.test.js` 在主流 `curl` 命令、含 `@` 特殊密码、IPv6、中英文键值块或重复行场景出现解析错误、漏判重复或响应泄露明文密码，则代理导入假设不成立。
3. 若并发调用 `accountsStore.update` 与 `configStore.update` 仍丢失任意字段，或 `getRuntimeStatus().config.publishUploadTimeoutSeconds` 在保存后仍缺失并导致 UI 回弹到 `600`，则可靠性修复假设不成立。
4. 在 `ego-browser` 真实浏览器中核查代理粘贴自动识别与批量导入弹窗（亮/暗主题与 `390px` 窄屏），若出现布局溢出、对比度不足、未鉴权可访问或跨站写未被拦截，则阻断合入。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：contract
- 决策边界：为 `omnimux-social` 新增浏览器端行为拟人交互引擎、`POST /omnimux/social/proxies/parse` 路由及 `social_runtime_manage` 的 `parse_proxies` 动作，强化 `import_proxies` 去重校验，并修复配置回显与并发丢写；保持 PiBrowse 进程外边界、零 `Runtime.enable`、AGPL-3.0 协议与 `dsh-ui-kit` 视觉规范不变。

### 对标 1：Moltskin-Browser（MIT）

- 来源：yushui2022/Moltskin-Browser
- 固定版本：`98842a74ec2faca34d5ad3ea0d0c157c02f491d8`
- 证据引用：https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/humanize.py 与 https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/proxy_parser.py 及 https://github.com/yushui2022/Moltskin-Browser/issues/115
- 证据等级：source-read
- 许可证核验：MIT License，仅吸收算法设计思路与数据边界校验原则，未复制第三方代码、文案或视觉资产。
- 借鉴点：采用按标签页记忆光标起始位置、目标框内二维高斯偏移采样（输入框偏左、按钮居中略偏）、费茨定律与三次贝塞尔弧线轨迹、惯性滚轮步进及长文本分段提交；借鉴代理粘贴支持 `curl` 命令、扩展 URI、紧凑串与键值块，并从最后一个 `@` 切分以保留密码内的 `@` 字符。
- 不采用及原因：不采用其明文 HTTP 归属地直连探测（与 Issue `#128` 暴露的代理绕过与明文泄露风险冲突），不采用其代理/账号密码明文回显与托管密码库，也不引入其 Python 运行时或独立 UI 体系。
- 反面样本或已知限制：其公开 Issue `#115` 记录了批量代理重复行被误分配给两个环境的问题，Issue `#128` 记录了未走代理且使用明文 HTTP 探测出口 IP 的隐私缺陷；本方案通过批内与存量双重查重及纯离线解析避免上述缺陷。

### 对标 2：PiBrowse（AGPL-3.0-or-later，当前底层驱动）

- 来源：aronhy/pibrowse
- 固定版本：`c72bc3654e7c70d6d5b654c30ee105e99cd60cba`
- 证据引用：https://github.com/aronhy/pibrowse/tree/c72bc3654e7c70d6d5b654c30ee105e99cd60cba
- 证据等级：source-read
- 许可证核验：AGPL-3.0-or-later，当前作为进程外本地 Sidecar 通过 Unix Socket 与 MCP 交互，本 PR 不修改或内嵌其源码。
- 借鉴点：复用现有 `proxies.upsert` 与 `proxies.importMany` 契约，将解析、脱敏与查重放在插件层执行，确保不同底层驱动行为一致。
- 不采用及原因：不在插件层直接调用未标准化原始文本透传 `importMany`，避免厂商 `curl` 片段、智能引号或重复行直接污染底层代理池。
- 反面样本或已知限制：当前 Sidecar 预编译产物仅覆盖 `darwin-arm64`，且代理接口本身不提供富格式 `curl` 解析与脱敏预览。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动） | 保持固定中心点点击与逐字段手填代理，零新增模块 | 机械点击特征明显，批量录入代理耗时且无法拦截重复节点，上传超时回弹与丢写持续存在 | 代理商复制带 `-U/-x` 的 `curl` 串直接录入失败；并发同步账号与登录探测时后写覆盖前写 | 放弃 |
| 方案 B（推荐方案：原创拟人引擎 + 多格式脱敏解析导入 + 串行写队列修复） | 低依赖获得双模式行为拟人交互、一站式智能粘贴/批量导入查重，并修复真实并发与配置回显缺陷 | 增加 2 个纯 JS 核心模块、1 个鉴权解析路由与批量导入弹窗，需补全单测与双主题浏览器核查 | 极小元素（宽高 ≤ 4px）退化为中心点；超长或非 ASCII 文本切分分段输入以防超长耗时，不模拟物理 IME 逐拼音击键 | 采用 |

### 证伪条件与最小验证

- 推翻条件：拟人点击在现有发布适配器单测中引发超时/点击失效或触发 `Runtime.enable`；代理批量解析在 `curl`、IPv6 或含 `@` 密码用例失败或泄漏明文密码；新增路由未通过未鉴权/跨站拦截测试。
- 最小实验：先在独立单测中用固定伪随机种子验证轨迹收敛与安全内边距、用 8 类真实代理格式样本与重复样本验证脱敏解析输出、用并发 `Promise.all` 验证账本与配置写队列零丢写，再经隔离浏览器验证亮/暗主题与窄屏弹窗交互。
- 原创与许可证声明：本方案涉及的全部 Node.js 与 React 代码均为 OmniMux 原创实现，未复制第三方源码、文案或视觉资产；无需向 `NOTICE` 追加第三方代码复制声明。

## 回归验证

### 格式错误代理行预览密码脱敏与 URI 保真

- 输入范围：含 `@`、`?`、`#`、`/`、空格与转义引号密码的 URI 与裸串（`http://user:my@secret@badhost:99999`、`http://user:pw?q@203.0.113.1:99999`、`http://user:pw#h@203.0.113.1:99999`、`http://user:pw/s@203.0.113.1:99999`、`http://user:my secret@203.0.113.1:99999`、`“user:my@secret@badhost:99999”` 等）、交换式 `host:port@user:pass`、`host:port:user:pass`、`curl -U`/`--proxy-user`/`--user` 认证串（含紧凑写法、带引号空格与反斜杠转义）、中英文键值密码行（`密码：`/`代理密码：`/`password`/`pw`/`secret`/`proxy_password`）、混合键值批处理文本，以及带尾斜杠合法 URI `http://user:pw@203.0.113.1:8080/`。
- 性质：上述被测非法或混合代理行的脱敏预览及序列化响应均不得包含原始明文密码且 `containsLeakedSecret` 返回 `false`，同时合法 URI 预览保持 `http://user:***@203.0.113.1:8080/` 不被误截断。
- 属性用例：`plugins/plugins/omnimux-social/src/engine/proxy-parser.test.js`
- 撤回后失败：将 `proxy-parser.js` 撤回至 `403644b71` 后运行 `node --test plugins/plugins/omnimux-social/src/engine/proxy-parser.test.js`，退出码 1，`AssertionError [ERR_ASSERTION]: Preview leaked "secret" for http://user:my@secret@badhost:99999: http://user:***@secret@badhost:99999`。
- 恢复后通过：使用结构化脱敏实现后运行 `node --test plugins/plugins/omnimux-social/src/engine/proxy-parser.test.js`，2/2 全部通过，退出码为 0。
