# v2.0.28 之后的历史缺陷属性测试

## 范围

[提交区间](https://github.com/omnimux-ai/omnimux-client/compare/v2.0.28...78867f37)从发布提交 `fb4142d57196942f0af054fab3be425c13b04f89` 之后开始，止于 `78867f3716aa161a1eab8b8ba125df69fd36176c`。主干共 99 个提交，47 个以 `fix` 开头。以下逐提交核对合入 PR、关联工单、代码差异和当时触及的回归入口。破折号表示 GitHub 无关闭关联，且本次尚未核实独立工单。续修关联原故障，跨入口的不同失败分别取证。

## 验收

- 写生成器之前先写一句明确属性，包含受支持的输入、操作和可观察结果。由现有测试入口执行历史夹具及生成样本，有限输入域穷举，其他输入保留可复现的种子和反例。
- 对每条属性保持测试和输入固定，分别在对应修复撤回和恢复后执行。验收要求在历史故障的业务断言失败，恢复后通过。旧版缺少入口时，在两个版本共有入口取证。
- 硬件、原生窗口、系统文件描述符、真实进程及提供方行为继续使用原回归，记录运行环境、原用例可覆盖的失败和生成测试边界。防御修复在保留防护的代码上验证离线契约。
- 历史 PR 的验收记录只用作证据索引。本次实际的撤回和恢复结果在属性清单记录。合并前在现有必跑任务中核对各属性能被发现和执行。

## 提交盘点

“修复”包括已存在的故障，可能与功能同一提交。“新增”包括有同批 review 反例的首次交付。“改版”依当时规格改变预期行为。“退役”保留可追溯的历史入口。“验收”记录测试或门禁增量。同批新增路径的 review 修补作为同一交付的历史证据，除非找到更早已存在故障的代码入口。

| 提交 | 合入 PR | 工单 | 分类 | 变更和原回归线索 |
| --- | --- | --- | --- | --- |
| `81bca9bd` | [#491](https://github.com/omnimux-ai/omnimux-client/pull/491) | [#490](https://github.com/omnimux-ai/omnimux-client/issues/490) | 新增 | Clip R1 配方保存、查找和应用。差异中的配方修正发生在 R1 合入前。 |
| `ef6fbb94` | [#494](https://github.com/omnimux-ai/omnimux-client/pull/494) | — | 修复及改版 | 产品封面被裁、相同轮询造成重渲染、旧轮询覆盖新保存或重新进入后封面陈旧。基线可查 stage-data.test.js 和 product-cover-preview.spec.js。 |
| `967c48f4` | [#493](https://github.com/omnimux-ai/omnimux-client/pull/493) | — | 修复及改版 | 既有首启会话误以 DeepSeek 凭据判断，失效或替换的授权可丢失续接且设置异常阻断选择。基线可查 account-continuation.spec.ts、LoginGate.test.js、api-auth.test.js 和 NativeRuntimeSetup.behavior.test.mjs。 |
| `03b38e55` | [#495](https://github.com/omnimux-ai/omnimux-client/pull/495) | — | 修复 | 首启期间导航仍占据界面，样式状态覆盖原生 hidden。基线可查 nav-rail.e2e.test.js。 |
| `a2a87466` | [#497](https://github.com/omnimux-ai/omnimux-client/pull/497) | — | 改版 | 首启 Agent 状态、进度表达和重复信息收敛，规格保留安装中重挂载的行为检查。 |
| `38c7a452` | [#498](https://github.com/omnimux-ai/omnimux-client/pull/498) | — | 修复及改版 | 首启授权对话框打开不获焦，Escape 关闭后不还焦。首启队列与普通登录分流，基线可查 auth-gate.test.js 和 NativeRuntimeSetup.behavior.test.mjs。 |
| `740f9b89` | [#505](https://github.com/omnimux-ai/omnimux-client/pull/505) | [#499](https://github.com/omnimux-ai/omnimux-client/issues/499) | 退役清理 | 清理已退役查看器历史面板、缓存和测试目录，保留现有查看器入口。 |
| `21b8bf4c` | [#506](https://github.com/omnimux-ai/omnimux-client/pull/506) | [#500](https://github.com/omnimux-ai/omnimux-client/issues/500) | 退役清理 | 删除已无生产引用的市场自更新器、Composer 兼容模块及未用插件文件，现行检查仍保留。 |
| `c5b2c3eb` | [#504](https://github.com/omnimux-ai/omnimux-client/pull/504) | [#487](https://github.com/omnimux-ai/omnimux-client/issues/487) | 修复 | 折叠时业务区留下 280px 空白，回首页退出全屏状态异常，市场搜索和卡片对比度或列布局异常。基线可查 nav-rail.e2e.test.js、plaza-contrast-grid.e2e.test.js。首页问题续修见 #511。 |
| `9685f9ed` | [#508](https://github.com/omnimux-ai/omnimux-client/pull/508) | [#507](https://github.com/omnimux-ai/omnimux-client/issues/507) | 修复 | 配方禁用项提示仅命中文字，压缩音频节拍误回退，视频工具输出含宿主拒收的非无损 JSON。基线可查 card-context-menu.test.js、native-live.test.js、understand.test.js 和 capabilities.test.js。 |
| `e6b9d1fb` | [#509](https://github.com/omnimux-ai/omnimux-client/pull/509) | [#501](https://github.com/omnimux-ai/omnimux-client/issues/501) | 退役清理 | 移除已删除插件对应的测试、预算及 QA 引用。保留剩余同源授权和 HTTP 边界用例。 |
| `53164778` | [#510](https://github.com/omnimux-ai/omnimux-client/pull/510) | [#502](https://github.com/omnimux-ai/omnimux-client/issues/502) | 退役清理 | 移除旧桌面壳残留和已无调用方的插件事件兼容入口。保留 HMR 正常路径测试。 |
| `af9579d1` | [#513](https://github.com/omnimux-ai/omnimux-client/pull/513) | [#512](https://github.com/omnimux-ai/omnimux-client/issues/512) | 新增 | 从时间轴导出复刻配方 R2a，GraphicInstance 和宿主同步修补在本功能合入前。 |
| `ce0709f7` | [#517](https://github.com/omnimux-ai/omnimux-client/pull/517) | [#514](https://github.com/omnimux-ai/omnimux-client/issues/514) | 新增 | 新增单配方多商品批量队列。崩溃恢复、轮询和状态修补针对同批新增路径。 |
| `b043940d` | [#518](https://github.com/omnimux-ai/omnimux-client/pull/518) | [#516](https://github.com/omnimux-ai/omnimux-client/issues/516) | 修复 | macOS 拖拽区吞掉顶栏展开收起点击，锚点缺失还须清理挂点。基线可查 sidebar-toggle-topbar.test.js 和 nav-rail.e2e.test.js。真实点击依赖 Electron。 |
| `9c55a13d` | [#515](https://github.com/omnimux-ai/omnimux-client/pull/515) | — | 新增 | 新增 Alpha 档位和发布规则，相关契约围绕新档位在合入前补齐。受管快照后续独立故障见 #528 和 #527。 |
| `9e025676` | [#519](https://github.com/omnimux-ai/omnimux-client/pull/519) | [#432](https://github.com/omnimux-ai/omnimux-client/issues/432) | 修复及改版 | #432 前半。浏览器过期或失败配对反馈失真，产品多行编辑期间换行或尾空格丢失，资产批删词条缺失、生成物转资产缺文件、文件夹返回需双击。灵感排序键缺失、错误状态误作成功、重开保留旧链接或丢失提交结果、危险项自动焦点、标记被旧读取覆盖、视频范围缺默认与草稿关闭无确认。原用例和验收见 ux-overhaul-content.spec.md。 |
| `0b00c474` | [#524](https://github.com/omnimux-ai/omnimux-client/pull/524) | [#520](https://github.com/omnimux-ai/omnimux-client/issues/520) | 修复 | macOS 展开按钮与窗口控件错位，左右栏背景不一致，降低透明度时样式覆盖错误。基线可查 sidebar-toggle-topbar.test.js、nav-rail-reduced-transparency.e2e.test.js。 |
| `270b93e0` | [#525](https://github.com/omnimux-ai/omnimux-client/pull/525) | [#522](https://github.com/omnimux-ai/omnimux-client/issues/522) | 新增 | 新增沙箱代码动效渲染与媒体重链接，锁、清理和命名修补属于同一新路径。 |
| `eff3df18` | [#523](https://github.com/omnimux-ai/omnimux-client/pull/523) | [#496](https://github.com/omnimux-ai/omnimux-client/issues/496) | 新增及修复 | 新增 Bots 默认禁用 Bundle 和桌面入口。保留既有项目搜索与导航通知顺序，后者另有 #526 的独立重入修复。Bots inbox 持久化与关闭前刷历史是在首批交付中修补的新行为，基线可查 host/index.test.js。 |
| `96c1dbe3` | [#528](https://github.com/omnimux-ai/omnimux-client/pull/528) | — | 修复 | 同步时 semver 依赖没有解析到受管 UI kit 快照，导致导出子路径缺失。基线可查 sync-repeat-install.test.mjs。#527 扩展校验。 |
| `a4dfd7f1` | [#529](https://github.com/omnimux-ai/omnimux-client/pull/529) | — | 修复 | 中止或发布失败时流异步关闭借用的文件描述符，已复用的描述符也可能被关闭。基线可查 ingest-fd-ownership.test.js。 |
| `13d68e97` | [#526](https://github.com/omnimux-ai/omnimux-client/pull/526) | — | 修复 | 导航同步回调重入导致递归溢出或重复收起。基线可查 nav-rail-reentrancy.test.js。 |
| `b2ce4281` | [#527](https://github.com/omnimux-ai/omnimux-client/pull/527) | — | 修复 | 在 #528 基础上校验依赖声明、选择同步和旧快照。未参与同步的不规范快照须显式失败。基线可查 sync-targets.test.mjs。 |
| `1332db54` | [#531](https://github.com/omnimux-ai/omnimux-client/pull/531) | [#521](https://github.com/omnimux-ai/omnimux-client/issues/521) | 修复 | 同一 Host 服务随 Cordis 包装重挂产生不同 HMR epoch。基线可查 hmr/host.test.js。 |
| `9f38fb72` | [#532](https://github.com/omnimux-ai/omnimux-client/pull/532) | [#432](https://github.com/omnimux-ai/omnimux-client/issues/432) | 修复及改版 | #432 后半。重授权回流失真、无账号或失败时仍能同步或导出、发布草稿退出丢改动、账号错误与未登录混淆、浏览器下载取消后临时文件未清理、选品任务阻塞或重置不刷新、确认弹窗属性错配。原入口见 ux-overhaul-ops.spec.md，账号、发布、PiBrowse 旧插件后续由 #583 退役。 |
| `532e2883` | [#530](https://github.com/omnimux-ai/omnimux-client/pull/530) | [#521](https://github.com/omnimux-ai/omnimux-client/issues/521) | 新增验收 | 新增桌面 Golden 真实组装架和三条路径。过程中发现的缺陷由 #526、#529、#531 分别交付。 |
| `7f5030dd` | [#511](https://github.com/omnimux-ai/omnimux-client/pull/511) | [#487](https://github.com/omnimux-ai/omnimux-client/issues/487) | 修复 | 续修 #504 的业务区返回首页后侧栏仍收起、直接进业务区未获焦、异步授权丢失原焦点意图。基线可查 tab-viewport-reconciler.test.js 和 non-session-open.test.js。 |
| `6c05664b` | [#533](https://github.com/omnimux-ai/omnimux-client/pull/533) | [#503](https://github.com/omnimux-ai/omnimux-client/issues/503) | 修复 | 市场插件列表读取错误 Profile、安装状态与产品档位不符，加载或重试阶段可遗留旧结果。基线可查 builtin-plugins.test.ts 和 plugins-column.e2e.test.js。 |
| `43ed2f8d` | [#537](https://github.com/omnimux-ai/omnimux-client/pull/537) | [#536](https://github.com/omnimux-ai/omnimux-client/issues/536) | 修复 | 更多与导航复用历史 pin 时仍显示已无入口的应用项。基线可查 explore-more-menu.test.js 和 sidebar-coordinator.test.js。 |
| `1d2c9899` | [#539](https://github.com/omnimux-ai/omnimux-client/pull/539) | — | 新增 | 新增推文场景分流与专用编排桥接。后续真实写回目标缺陷见 #573。 |
| `2ae0cfc1` | [#540](https://github.com/omnimux-ai/omnimux-client/pull/540) | [#538](https://github.com/omnimux-ai/omnimux-client/issues/538) | 修复 | 复合 Button 的图标和文字被同一裁剪包装压缩。基线可查 Button.layout.test.js 和 Button.layout.e2e.test.js。 |
| `fcca855c` | [#545](https://github.com/omnimux-ai/omnimux-client/pull/545) | [#544](https://github.com/omnimux-ai/omnimux-client/issues/544) | 修复及新增 | 已有 IndexTTS 参考音频路径缺少上游接收所需的托管引用。基线可查 voice-clone.test.js 和 reference-storage/prepare.test.js。新增语音参数承接另计，安全边界仅验证已修复契约。 |
| `bed1d207` | [#543](https://github.com/omnimux-ai/omnimux-client/pull/543) | [#535](https://github.com/omnimux-ai/omnimux-client/issues/535) | 修复及新增 | 同步上游能力并修复 alpha.2 的既有图片附件形态、流会话隔离、被动历史、撤销删除、临时模型和会话关联等。基线可查 panel-attachment-ref.spec.ts、session-deferral.spec.ts、session-purge.spec.ts、server.spec.ts。安全契约维持现有离线检查。 |
| `e088fd23` | [#546](https://github.com/omnimux-ai/omnimux-client/pull/546) | — | 改版 | 推文文字标记换云图标，保留既有场景分流检查。 |
| `9fede2f5` | [#552](https://github.com/omnimux-ai/omnimux-client/pull/552) | [#541](https://github.com/omnimux-ai/omnimux-client/issues/541) | 新增 | 统一账号、渠道席位、发布入口，ConnectModal 窄卡问题后由 #556 修复。 |
| `017cab75` | [#548](https://github.com/omnimux-ai/omnimux-client/pull/548) | [#547](https://github.com/omnimux-ai/omnimux-client/issues/547) | 修复及改版 | 推广视频插件档位的同时修正已退役的拆解工具推荐，并让分析与反推接受原契约承诺的虚拟视频引用。基线可查 reference-navigation.test.js、resolve-local-video.test.js 和 virtual-reference.test.js。 |
| `1c36ca18` | [#550](https://github.com/omnimux-ai/omnimux-client/pull/550) | [#549](https://github.com/omnimux-ai/omnimux-client/issues/549) | 新增 | 同步可信输入、剪贴板、文件上传、截图和 Composer 功能。原 OmniMux 特有场景由新增测试保真。无独立的既有故障证据。 |
| `aa64dae4` | [#554](https://github.com/omnimux-ai/omnimux-client/pull/554) | [#553](https://github.com/omnimux-ai/omnimux-client/issues/553) | 修复 | 首扫加载态与真实空态混淆，再扫描或乱序时界面会闪空。基线可查 NativeRuntimeSetup.behavior.test.mjs 和 agent-scan-loading.e2e.test.js。 |
| `7b10c15b` | [#556](https://github.com/omnimux-ai/omnimux-client/pull/556) | — | 修复 | 连接弹窗仅一或两条渠道时固定三列压缩卡片。基线可查 ConnectModal 对应界面用例；#583 退役旧插件。 |
| `e3ce227a` | [#557](https://github.com/omnimux-ai/omnimux-client/pull/557) | [#551](https://github.com/omnimux-ai/omnimux-client/issues/551) | 新增 | 新增广告复刻技能、原生技能选单接入及剪辑技能说明。 |
| `ba00910d` | [#558](https://github.com/omnimux-ai/omnimux-client/pull/558) | — | 修复 | Chrome 扩展上下文失效后内容脚本仍运行或抛出错误，监听未释放。基线可查 content-context-invalidated.spec.ts。 |
| `b08eb862` | [#561](https://github.com/omnimux-ai/omnimux-client/pull/561) | [#555](https://github.com/omnimux-ai/omnimux-client/issues/555) | 新增 | 新增显式启用的 DevTools 能力；返回值约束和错误码在同一能力合入前完成。维持已修复离线防御契约。 |
| `41e883ae` | [#562](https://github.com/omnimux-ai/omnimux-client/pull/562) | [#560](https://github.com/omnimux-ai/omnimux-client/issues/560) | 修复 | 首启 Agent 宽窄切换时底部主操作偏离或卡片溢出。基线可查 agent-live-view.test.js 和 agent-onboarding-footer.e2e.test.js。 |
| `f642be41` | [#563](https://github.com/omnimux-ai/omnimux-client/pull/563) | [#559](https://github.com/omnimux-ai/omnimux-client/issues/559) | 新增 | 首次交付无界面 Clip 组装，幂等、暂存、流探测与画布互斥处于同一交付。 |
| `4b62ad41` | [#569](https://github.com/omnimux-ai/omnimux-client/pull/569) | [#568](https://github.com/omnimux-ai/omnimux-client/issues/568) | 修复 | 权限选择器未实际可点，临时会话无法读取已有技能。基线可查 panel-commands-permissions.spec.ts 和 session-deferral.spec.ts。 |
| `fe48c2de` | [#571](https://github.com/omnimux-ai/omnimux-client/pull/571) | [#567](https://github.com/omnimux-ai/omnimux-client/issues/567) | 修复及新增 | 旧画布调度中慢视频阻塞独立图片任务。基线可查 modalityConcurrency.test.mjs。新增并发配置和提供方退避属于同一方案的功能扩展。 |
| `ce847dac` | [#573](https://github.com/omnimux-ai/omnimux-client/pull/573) | — | 修复 | 锚点重挂后推文写回错误编辑器，通用网关错误未本地化。基线可查 twitter-copilot-detached-anchor.spec.ts。 |
| `146bec84` | [#570](https://github.com/omnimux-ai/omnimux-client/pull/570) | — | 新增 | 首次交付角色工作台与模型设置。 |
| `1819d383` | [#572](https://github.com/omnimux-ai/omnimux-client/pull/572) | [#564](https://github.com/omnimux-ai/omnimux-client/issues/564) | 新增 | 首次交付社媒运行时、账号与阶段入口，IPC 对齐属同批新产品契约。 |
| `cad26eb5` | [#576](https://github.com/omnimux-ai/omnimux-client/pull/576) | [#575](https://github.com/omnimux-ai/omnimux-client/issues/575) | 新增 | 新增会话亮点画廊、提示词抽屉及分享入口。基线问题由 #587 和 #641 独立修复。 |
| `93e63276` | [#574](https://github.com/omnimux-ai/omnimux-client/pull/574) | [#534](https://github.com/omnimux-ai/omnimux-client/issues/534) | 修复及新增 | 首次交付 M0/M1 团队行为；既有封装测试的数据目录可能锚到宿主真实配置，基线可查 data-directory.spec.ts 和 Golden。新 M1 模态与参数 review 修补属于同批。 |
| `94272263` | [#577](https://github.com/omnimux-ai/omnimux-client/pull/577) | [#565](https://github.com/omnimux-ai/omnimux-client/issues/565) | 新增 | 首次交付风控与受控发布；风险键和预检 review 修补处于同一新增路径。 |
| `25565ea6` | [#578](https://github.com/omnimux-ai/omnimux-client/pull/578) | — | 修复 | 新版归档缺旧预设树时，宿主定位和隔离初始化失败。基线可查 host-runtime-layout.test.mjs 和 test-env-bootstrap-fresh.test.mjs。 |
| `1aaffb8b` | [#582](https://github.com/omnimux-ai/omnimux-client/pull/582) | — | 修复 | 隔离物化未发现双层插件目录，可能生成悬空链接。基线可查 test-env-bootstrap.test.mjs。 |
| `32647bf6` | [#581](https://github.com/omnimux-ai/omnimux-client/pull/581) | [#580](https://github.com/omnimux-ai/omnimux-client/issues/580) | 修复及改版 | 角色工作台既有预览布局、极性对比、复制和重新生成参数回填有故障。基线可查 stage-contract.test.js。悬停对比后续由 #588 续修。 |
| `b439e48f` | [#583](https://github.com/omnimux-ai/omnimux-client/pull/583) | [#566](https://github.com/omnimux-ai/omnimux-client/issues/566) | 退役迁移 | 回收三个旧插件和旧注册入口，由统一社媒承接等价能力。历史版本保留 #532、#556 的原测试入口。遗留配置清理由 #602 补齐。 |
| `940a567f` | [#586](https://github.com/omnimux-ai/omnimux-client/pull/586) | — | 修复 | 隔离覆盖遗漏已打包的依赖，导致初始化缺模块。基线可查 test-env-bootstrap.test.mjs。 |
| `eec5806e` | [#587](https://github.com/omnimux-ai/omnimux-client/pull/587) | — | 修复 | 查看器暗色 Badge 对比不足，来源抽屉提示词盒越界。基线可查 session-highlights-lineage.test.js。 |
| `1741fc16` | [#588](https://github.com/omnimux-ai/omnimux-client/pull/588) | — | 修复 | 角色工作台已选按钮在 hover 或 active 时覆盖前景背景，文字难辨。基线可查 stage-contract.test.js。 |
| `c4bb9507` | [#584](https://github.com/omnimux-ai/omnimux-client/pull/584) | — | 修复 | STT 丢失细粒度时间戳，工作流丢弃或接受不合法的分段，下载和音频返回遇通用 MIME 时无法识别。基线可查 stt.test.js、speechToTextRoutes.test.mjs、download-retry.test.mjs、speech.test.js。 |
| `5836aca6` | [#585](https://github.com/omnimux-ai/omnimux-client/pull/585) | — | 修复 | 多参考图同时带入两套不兼容字段致网关拒收。基线可查 gateway-truth-reconciliation.test.js。 |
| `4e6d9377` | [#589](https://github.com/omnimux-ai/omnimux-client/pull/589) | [#579](https://github.com/omnimux-ai/omnimux-client/issues/579) | 新增及修复 | 首次交付 M2 调度、交接及待办。Host 打包冒烟已有固定端口冲突，改为分配临时端口。新交接认领竞态、取消、队列和关停缺陷可从同批 review 源码与 scheduler.test.js 等追溯。 |
| `5ae128c4` | [#591](https://github.com/omnimux-ai/omnimux-client/pull/591) | [#590](https://github.com/omnimux-ai/omnimux-client/issues/590) | 新增 | 首次交付 M3 群聊、目标及任务。房间切换、实时行和群聊 390px 布局故障记录于同批 review。可从 group-chat-ui.e2e.test.js 追溯。 |
| `96bd89ef` | [#595](https://github.com/omnimux-ai/omnimux-client/pull/595) | — | 修复及新增 | 既有参考媒体限制被硬编码，切换模型时草稿可能丢失。基线可查 model-eligibility.test.js 与 stage-contract.test.js。动态契约扩展属于新能力。 |
| `ad1870dc` | [#594](https://github.com/omnimux-ai/omnimux-client/pull/594) | [#593](https://github.com/omnimux-ai/omnimux-client/issues/593) | 修复及新增 | 扩展平台之余修复已有 PiBrowse 页面入口、调试协议、已启动配置复用及端口发现。基线可查 pibrowse-fixes.test.js。实际 Chromium 和平台登录保留隔离运行验收。 |
| `d53f5e14` | [#598](https://github.com/omnimux-ai/omnimux-client/pull/598) | — | 修复 | 模型画幅错被转成兼容像素，分辨率大小写不匹配。基线可查 gpt-image-2.test.js 和 service-http-tools.test.js。 |
| `3233cb3d` | [#599](https://github.com/omnimux-ai/omnimux-client/pull/599) | [#596](https://github.com/omnimux-ai/omnimux-client/issues/596) | 新增 | 首次交付本地素材联系表和媒体观察缓存。 |
| `5afeeb53` | [#606](https://github.com/omnimux-ai/omnimux-client/pull/606) | [#603](https://github.com/omnimux-ai/omnimux-client/issues/603) | 修复及新增 | 新增角色生成物自动入库；已有工作台重选资产库预览引用时走错误解析路径，刷新也遗漏资产变更。基线可查 asset-sync.test.js 和 service-http-tools.test.js。 |
| `76a4bdfc` | [#602](https://github.com/omnimux-ai/omnimux-client/pull/602) | [#597](https://github.com/omnimux-ai/omnimux-client/issues/597) | 修复及新增 | 新增社媒分析入口；既有 Dev 同步遗漏已退役插件的配置和物化依赖。基线可查 sync-retired-prune.test.mjs。 |
| `a4e76177` | [#605](https://github.com/omnimux-ai/omnimux-client/pull/605) | [#604](https://github.com/omnimux-ai/omnimux-client/issues/604) | 修复及新增 | 新增收藏入口反馈；已有公共素材长名和分隔符使保存失败，首次保存未广播入库变更。基线可查 cloud-local-bridge.test.js、cloud-save-flight.test.js 和 http-routes.test.js。 |
| `14f2ccbd` | [#612](https://github.com/omnimux-ai/omnimux-client/pull/612) | [#600](https://github.com/omnimux-ai/omnimux-client/issues/600) | 修复及新增 | 新增变速曲线、变换和响度能力。已有 SpeedEngine 未在项目重载或导出时补载，冻结和音高状态存在丢失路径。基线可查 headlessEdit.test.js 和速度同步相关用例。 |
| `f63c6b43` | [#618](https://github.com/omnimux-ai/omnimux-client/pull/618) | [#608](https://github.com/omnimux-ai/omnimux-client/issues/608) | 防御修复 | 灵感插件本地路由授权与浏览器桥。保留现有已修复契约与静态检查。 |
| `6160c05e` | [#619](https://github.com/omnimux-ai/omnimux-client/pull/619) | [#615](https://github.com/omnimux-ai/omnimux-client/issues/615) | 修复及新增 | 社媒已安装的独立运行时或旧 PiBrowse Core 未被发现或复用，工作台误呈未就绪；同时新增自动启动和一键准备。基线可查 runtime-bootstrap.test.js。 |
| `28b5810a` | [#620](https://github.com/omnimux-ai/omnimux-client/pull/620) | [#601](https://github.com/omnimux-ai/omnimux-client/issues/601) | 新增 | 新增本地多模态索引、查找和时间轴在场。OpenReel 索引和断连清理修补位于同一交付。 |
| `1b3520b9` | [#616](https://github.com/omnimux-ai/omnimux-client/pull/616) | [#607](https://github.com/omnimux-ai/omnimux-client/issues/607) | 修复及新增 | 旧的整理使用网格，无法对已有 DAG 布局按依赖定位。基线可查 planDagTidyLayout.test.mjs 及生产画布入口。多选连入和视图控制为新功能。 |
| `adf3d4f1` | [#621](https://github.com/omnimux-ai/omnimux-client/pull/621) | [#609](https://github.com/omnimux-ai/omnimux-client/issues/609) | 防御修复 | 工作流导入边界。保留已有路径授权与正常导入回归。 |
| `45a54825` | [#625](https://github.com/omnimux-ai/omnimux-client/pull/625) | [#617](https://github.com/omnimux-ai/omnimux-client/issues/617) | 新增及改版 | 抽取共享素材选择器，增强多选、拖拽、原生选文件降级。未找到单独已交付缺陷记录。 |
| `683a99d0` | [#624](https://github.com/omnimux-ai/omnimux-client/pull/624) | [#623](https://github.com/omnimux-ai/omnimux-client/issues/623) | 修复及新增 | 旧资产层将部分音频识别失败，Range 请求退回整文件，打开视频和音频路由不一致。基线可查 http-routes.test.js 和 media-preview-modal.e2e.test.js。 |
| `5151f973` | [#627](https://github.com/omnimux-ai/omnimux-client/pull/627) | [#622](https://github.com/omnimux-ai/omnimux-client/issues/622) | 修复 | 社媒账号分组错作项目外键，默认配置覆盖显式配置，登录阻塞、已打开配置复用失败、重新授权路径回用旧态及陈旧 CDP 连接。基线可查 login-chain-fixes.test.js。 |
| `8bd41c1d` | [#629](https://github.com/omnimux-ai/omnimux-client/pull/629) | [#626](https://github.com/omnimux-ai/omnimux-client/issues/626) | 新增 | 新增画布点选参考和提示词预设。窄屏联动调整见 #637。 |
| `ad32f298` | [#628](https://github.com/omnimux-ai/omnimux-client/pull/628) | [#610](https://github.com/omnimux-ai/omnimux-client/issues/610) | 防御修复 | 出站连接、重定向与媒体校验。保留已修复端的离线契约和原回归。 |
| `c1d0b426` | [#634](https://github.com/omnimux-ai/omnimux-client/pull/634) | [#611](https://github.com/omnimux-ai/omnimux-client/issues/611) | 防御修复 | 写请求同源守卫与查看器资源访问边界。保留已修复端的现有回归。 |
| `e9f11dca` | [#636](https://github.com/omnimux-ai/omnimux-client/pull/636) | [#633](https://github.com/omnimux-ai/omnimux-client/issues/633) | 修复 | 网关暂时验证失败被当作退出登录，真授权错误过早结算，渠道错误提示未本地化。基线可查 api-auth.test.js、quota-precheck.test.js 和 stage-contract.test.js。 |
| `45cccff8` | [#637](https://github.com/omnimux-ai/omnimux-client/pull/637) | [#632](https://github.com/omnimux-ai/omnimux-client/issues/632) | 修复及改版 | 画布预设、多选及缩放控件调整，已交付窄屏参考点选横幅的布局另作浏览器回归。基线可查 canvas-ui-craft-alignment.test.mjs。 |
| `dfe3a02c` | [#640](https://github.com/omnimux-ai/omnimux-client/pull/640) | [#638](https://github.com/omnimux-ai/omnimux-client/issues/638) | 修复 | 接管的 sidecar 崩溃后持续离线，关闭或替换过程中的早期回执重新拉起旧操作，登录窗口停滞。基线可查 sidecar-recovery.test.js。 |
| `2ce83887` | [#639](https://github.com/omnimux-ai/omnimux-client/pull/639) | [#630](https://github.com/omnimux-ai/omnimux-client/issues/630) | 新增 | 新增调色、冻结、反转、轨道片段和多画幅重构，裁剪几何反例属于新增导出行为。 |
| `b207ad97` | [#641](https://github.com/omnimux-ai/omnimux-client/pull/641) | [#635](https://github.com/omnimux-ai/omnimux-client/issues/635) | 修复及改版 | 损坏素材无正确预览回退。基线可查 session-highlights-lineage.e2e.test.js。详情和画廊版式随新需求更新，前序暗色与溢出见 #587。 |
| `b1e266a2` | [#631](https://github.com/omnimux-ai/omnimux-client/pull/631) | [#592](https://github.com/omnimux-ai/omnimux-client/issues/592) | 修复及新增 | 首次交付 M4 记忆、检索和界面；既有 Chromium 退出阻塞及 BYOK 欢迎流程写入竞态另有修补。基线可查 shutdown.spec.ts、main-lifecycle.spec.ts 和 byok/http.test.js。M4 自身旧行为在同批 review 历史中核对。 |
| `db088818` | [#644](https://github.com/omnimux-ai/omnimux-client/pull/644) | [#642](https://github.com/omnimux-ai/omnimux-client/issues/642) | 修复及改版 | 已有角色历史窄卡图文裁切，历史名称词条大小写不匹配。基线可查 MediaCard.test.js 和 stage-contract.test.js。共享托盘样式为扩展。 |
| `9a86178e` | [#645](https://github.com/omnimux-ai/omnimux-client/pull/645) | [#643](https://github.com/omnimux-ai/omnimux-client/issues/643) | 新增 | 新增结构化 Clip 提及与提交时指针冻结，跨轮隔离修补属于该能力交付。原指针跟随行为保留。 |
| `250127e1` | [#648](https://github.com/omnimux-ai/omnimux-client/pull/648) | [#647](https://github.com/omnimux-ai/omnimux-client/issues/647) | 修复及新增 | 旧播放竞争、解码重建循环、FFmpeg 并发无上限。基线可查 mediaRegression.test.js 和真实 FFmpeg 用例。GPU 及真实编解码覆盖单列。 |
| `618be807` | [#650](https://github.com/omnimux-ai/omnimux-client/pull/650) | [#649](https://github.com/omnimux-ai/omnimux-client/issues/649) | 新增及修复 | 首次交付影子编辑与事务撤销；已有 live 编辑的 Undo/Redo 未同步关联的播放循环范围。基线可查 native-live.test.js 和 shadowDraft.test.js，须从旧 live 编辑入口隔离验证。 |
| `a5d55898` | [#652](https://github.com/omnimux-ai/omnimux-client/pull/652) | [#651](https://github.com/omnimux-ai/omnimux-client/issues/651) | 新增 | 首次交付持久擦洗缓存、搜索和自动剪辑。回退排序失败和缓存清理修补均发生在这些能力合入前。 |
| `e9c63def` | [#653](https://github.com/omnimux-ai/omnimux-client/pull/653) | — | 改版 | 依据用户反馈移除素材节点输出选择，原图结构字段、下游创建和提取路径继续有回归。基线可查 hide-node-output-picker.spec.md 和 ux-overhaul-workflow.test.mjs。 |
| `42ecedea` | [#654](https://github.com/omnimux-ai/omnimux-client/pull/654) | [#613](https://github.com/omnimux-ai/omnimux-client/issues/613) | 防御修复 | 请求容量、解压限制、更新说明来源和公开仓守卫。保留已修复端的现有回归。 |
| `2332d898` | [#655](https://github.com/omnimux-ai/omnimux-client/pull/655) | [#492](https://github.com/omnimux-ai/omnimux-client/issues/492) | 修复及验收 | 补纳 #578、#582、#586 的五组已有强制回归。修正 Alpha 声明加入后，Bots peer 校验测试夹具缺档位的已有主干失败，基线可查 verify-dsh-declaration-range.test.mjs。 |
| `ac9d28d9` | [#656](https://github.com/omnimux-ai/omnimux-client/pull/656) | [#521](https://github.com/omnimux-ai/omnimux-client/issues/521) | 新增验收 | 新增 Preview、Host 崩溃恢复和旧 Profile 的 Golden。已有行为用真实 Electron 复走。 |
| `78867f37` | [#657](https://github.com/omnimux-ai/omnimux-client/pull/657) | [#521](https://github.com/omnimux-ai/omnimux-client/issues/521) | 修复及验收 | 追加安装包和 Golden 路由。其中 Windows 市场编译换行导致准备阶段误判生成产物，基线须通过 Windows Market 编译输出。Windows 回执用例刻意容许 CR 差异，单跑回执无法证明 LF。 |

## 属性与历史对照

### 桌面启动、同步与退出

| 工单／PR · 修复 | 属性与输入生成器 | 测试入口与历史对照 |
| --- | --- | --- |
| #578 · `25565ea6` 宿主归档识别 | 对有新版标记且无旧预设的 ASAR，只有存在实体 CLI 文件时才能解析。真实临时归档目录表交叉生成文件、缺失、同名目录，及有无额外入口。 | `plugins/scripts/host-runtime-layout.test.mjs` 的 `property #578`。单文件逆向 Git 差异后无法识别合法归档，报 `preset-root-missing`；恢复后通过。 |
| #578 · `25565ea6` 缺旧预设目录 | 对无随包预设树的宿主，只有隐式预设根、且 Profile 已声明预设时可以省略追加 patch。生成两个 bundle 名、有无预设声明及显式/隐式根。 | `plugins/scripts/test-env-bootstrap-fresh.test.mjs` 的 `property #578`。单文件逆向差异后误报 `TEST_ENV_PRESET_ROOT_MISSING`；恢复后通过。 |
| #582 · `1aaffb8b` 工作树插件未发现 | 对嵌套或旧平铺布局，隔离 Profile 应加载工作树中的插件，且每个已创建链接有实际目标。组合布局、已安装集合和新增集合。 | `plugins/scripts/test-env-bootstrap.test.mjs` 的 `property #582`。逆向源差异后只发现默认集合（3 个，预期 2 个）；恢复后通过。文件树和子进程为受控夹具，现有真实桌面启动验收保留。 |
| #586 · `940a567f` 缺运行时 bundle | 对 Dev 未装但 Profile 声明的 runtime bundle，隔离 Profile 应优先采用归档或解包运行时，再采用工作区版本，写入的依赖指向实有文件且 Dev 清单原样。生成两个包名和来源组合。 | `plugins/scripts/test-env-bootstrap.test.mjs` 的 `property #586`。逆向源差异后声明包未物化；恢复后通过。archive 回调为夹具，保留原 ASAR 提取接口和真实桌面验收。 |
| #528 · `96c1dbe3` 版本依赖未规范化 | 对合法版本声明，离线 Bash 同步后仍应从管理快照解析同一个 UI kit 子路径。生成准确、caret、tilde 和组合比较器（4 个）。 | `plugins/scripts/sync-repeat-install.test.mjs` 的 `property #528`。运行相同测试并分别由 Git 提取修复父提交和修复提交的 `sync-stable.sh` 后，原来四种声明都在子路径导入预检失败，修复提交及范围结束基线均通过。 |
| #527 · `b2ce4281` 无效依赖声明 | 对被选插件的非对象依赖或无效 kit 声明，同步应报相应诊断且省略 Profile/快照写入。生成数组、字符串、布尔字段和五种无效 kit 语义。 | `plugins/scripts/sync-targets.test.mjs` 中 `fails closed before writing when a selected plugin has malformed dependencies or invalid dsh-ui-kit specs`。运行旧脚本时数组声明被接受且退出 0；固定版拒绝，无写入。 |
| #527 · `b2ce4281` 保留错误快照 | 对未选插件快照的非规范 kit 版本声明，无论是否安装 kit，命名同步均应拒绝且省略写入。三个有效 semver 范围和有无 kit 快照交叉生成。 | `plugins/scripts/sync-targets.test.mjs` 中 `rejects a named sync that would retain a non-canonical semver dsh-ui-kit snapshot`。旧脚本返回退出 0；固定版拒绝，无写入。两个 #527 属性均比较修复父提交、修复提交和范围结束基线的脚本。 |
| #597 / #602 · `76a4bdfc` 退役插件残留 | 对档位配置中已退役的包，无论是否 scoped 或有重复 bundle 条目，全量同步都应清理依赖、加载条目、快照、安装和 virtual store，同时保留在用插件。生成普通和 scoped 包名，保留历史三个包。 | `plugins/scripts/sync-retired-prune.test.mjs` 的 `property #602`。逆向差异后退役包依赖仍在；恢复后通过。 |
| #493 · `967c48f4` 首启交接 | 对账号仍待继续的 Next Profile，先渲染 runtime slot，由 runtime ready 触发一次交接，不应自动登录或重启。生成凭据状态、待重启状态和保存结果。 | `app/dsh-desktop-next/tests/account-continuation.spec.ts` 的 `property #493`。逆向差异后 slot owner 缺失；恢复后通过。真实账号授权保留独立验收。 |
| #534 / #574 · `93e63276` 测试 Profile 路径 | 对绝对的隔离路径覆盖值，打包和 Dev 的 Profile 位置均应使用该路径。生成自定义目录名及绝对、相对、空值、缺省输入。 | `app/dsh-desktop-next/tests/data-directory.spec.ts` 的 `property #574`。逆向差异后绝对值被忽略，回到宿主 appData；恢复后通过。物理安装、启动及 Profile 内容仍由打包回归验证。 |
| #592 / #631 · `b1e266a2` Electron 退出挂起 | 对成功退出产生的任意活跃／关闭窗口集合，应按顺序销毁活跃窗口、可选重启、退出；仅当 will-quit 到期未达才强制结束一次。fast-check 生成 0–5 个窗口、是否重启和 will-quit 到达阶段，固定 seed 631。 | `app/dsh-desktop-next/tests/shared/shutdown.spec.ts` 的 `property #631`。仅撤回强制退出计时器后缺 `exit:0`，恢复后通过。虚拟时钟仅覆盖协调器，真实 Chromium GPU／进程生命周期保留现有 Golden 及原生运行流程。 |
| #657 · `78867f37` Windows 打包换行 | Windows 打包准备阶段原故障记录涉及生成产物的换行字节。当前锁定的 Market TypeScript 5.9.3 直接验证相同 CRLF 输入，省略 `newLine` 与显式设定 LF 都产出相同 LF 字节。 | 保留 `.github/workflows/desktop-packaged-smoke.yml` 原平台校验和 `app/dsh-desktop-next/tests/shared/packaged-windows-build-receipt.spec.ts`。回执允许单独的 CR 差异，不能据此认定该旧换行故障已被重现；当前本地没有 Windows 打包历史重放。 |
| #492 / #655 · `2332d898` 回归套件登记和自身夹具补全 | 修复的缺口是已有测试未进强制门禁，以及既有 peer 检查夹具未随档位枚举增加 alpha。 | 保留 `plugins/scripts/verify-governance-registry.test.mjs`、`plugins/scripts/verify-dsh-declaration-range.test.mjs` 和原 CI 登记，不增加独立产品输入属性。 |

正常基线在 macOS 实跑。三个启动套件 75 项通过，0 跳过。三个桌面 Vitest 套件 35 项通过，0 跳过。Shell 生成属性中，四个 semver 范围、两项损坏声明属性及退役组共 8 个 runner 节点通过，0 跳过。逐项过滤命令及原始历史/已修输出见独立本地证据目录。

### Hub 首启、导航及 Bots

各属性均在 `78867f37` 的任务工作树实现。表内「红 → 绿」均以同一测试名运行同一生成器，历史变体在业务断言返回 1，恢复源码后返回 0。若完整历史补丁与后续提交相交，则将明确列出的修复检查恢复为原行为。测试中的系统、模型和登录数据均为本地夹具。

| 工单 / 合入 | 修复 | 既有与新增属性入口 | 对哪些输入，什么性质应始终成立 | 生成器与历史对照 |
| --- | --- | --- | --- | --- |
| #521 / #531 | `1332db54` | Hub `src/hmr/host.test.js`，`snapshot epoch tracks underlying Host service` | 对复用或替换 clientModules 服务的一系列挂载，路由响应的 epoch 应按真实服务身份保持或更新。 | 随机选服务，逐层套新代理，含历史双挂载；反向完整源补丁后同一服务的 epoch 改变，红 → 绿。 |
| #521 / #526 | `13d68e97` | Hub `src/client/nav-rail-reentrancy.test.js`，`bounds nested coordinator work` | 对生命周期回调发出的任意受控同步通知序列，协调器不应递归重入 place，并保持有界。 | 一次回调发 1–8 条通知，含原始一次；反向完整源补丁后调用深度为 2，红 → 绿。保留原延迟 DOM 提交与同步折叠用例。 |
| #493 | `967c48f4` | Hub `src/client/auth-gate.test.js`，`finishes first-run sign-in only` 与既有过期/重试样本 | 对任意可重试终止序列，首启登录应保留完成回调且只允许最后一次有效授权完成。 | 生成 expired、denied、error 的短序列；恢复旧拒绝策略导致首启回调提前取消，去掉旧回执围栏导致过期尝试完成，分别红 → 绿。授权请求使用受控回调。 |
| #498 | `38c7a452` | Hub `src/client/auth-gate.test.js`，`keeps pending first-run intents bound` | 对首启请求与普通登录并存的打开、失败、重试和结束序列，弹窗应保留首启样式直至首启请求结束。 | 枚举三种终止状态与两种结束动作；反向完整源补丁后 onboarding 未设置，红 → 绿。原 NativeRuntimeSetup 对话框和键盘回归保留。 |
| #495 | `03b38e55` | Hub `src/client/nav-rail.e2e.test.js`，`onboarding hides the navigation rail` | 对各窗口高度，进入首启应移除导航轨布局、焦点和点击区域，退出后恢复。 | Chromium 依次跑 800、580、1000px 高度；反向原 CSS 规则后 onboarding 仍为 flex、宽度仍为 36，红 → 绿。 |
| #504 | `c5b2c3eb` | Hub `src/client/workbench/host-fullscreen.test.js`，`same-frame bursts request only one native mode click` | 对同帧重复进出全屏请求，每次宿主提交前最多点击一次，提交后下次操作仍可触发。 | 生成进出全屏交替的突发序列，每次 2–9 个请求，DOM 在微任务提交；去掉历史去重检查后点击重复，红 → 绿。280px 间隙、主题与布局原 Chromium 回归保留并跑绿。 |
| #487 / #511 | `7f5030dd` | Hub `src/client/nav-rail.test.js`，`menu and pinned entries open the selected business tab` | 对已注册的业务入口菜单或固定快捷入口，点击应打开所选 tab 并传递 GUI 焦点。 | 两种注册条目和两种入口，历史固定 Clip 样本；撤回两路 focus 注入后记录缺 focus，红 → 绿。返回首页在 push 分栏的既有状态回归保留。 |
| #516 / #518 | `b043940d` | Hub `src/client/sidebar-toggle-topbar.test.js`，`mounts the actual toggle after` | 对侧栏锚点早于窗口拖拽区域的展开和收起状态，实际注入按钮应挂在该拖拽区域之后。 | 两主题和展开状态交叉；恢复在锚点挂载后按钮落入 root 子树，红 → 绿。原 Chromium 拖拽 DOM 模拟跑绿，原生 Electron 点击和窗口拖拽依赖实际桌面。 |
| #520 / #524 | `0b00c474` | 同上，`aligns Next macOS window controls` | 对 Next macOS 窗口模式切换，普通窗口中的按钮应保持 28px、纵向中心 y=24。 | 生成展开/折叠和全屏转换，含退出全屏的原样本；恢复旧尺寸/顶部后得到 32px/4px，红 → 绿。原 Chromium 左栏双主题和 reduced-transparency 证据独立保留。 |
| #536 / #537 | `43ed2f8d` | Hub `src/client/nav-rail.test.js`，`restored pinned preferences` | 对含已退役 apps 和有效固定入口的旧偏好，界面应按原顺序还原有效入口。 | 生成合法入口子集和 apps 插入位置；重新加入历史 apps 菜单条目后渲染死入口，红 → 绿。 |
| #553 / #554 | `aa64dae4` | Hub `src/client/NativeRuntimeSetup.behavior.test.mjs`，`pending first scan reserves its loading state` | 对首次扫描未回执，界面应显示骨架而非空态，并在后续成功或失败时清除加载态。 | 受控延迟响应，合法 Agent 子集与成功/失败；使用修复前 AgentPanel 后缺少骨架，红 → 绿。原重扫乱序、失效恢复以及 Chrome 几何用例保留。 |
| #560 / #562 | `41e883ae` | 同上，`an importable agent commits the model selected` | 对首启可复用订阅登录时的每个已选支持模型，主提交按钮应在选择器后并提交准确选项。 | 生成不同模型集合、顺序和被选项；反向 AgentPanel 修复后 footer 按钮缺失，红 → 绿。原 OAuth/设置兼容与 Chrome 几何用例保留。 |
| #633 / #636 | `e9f11dca` | Hub `src/client/quota-precheck.test.js`，`transient verification failures` | 对暂态校验错误后的有效额度答复，不应误弹登录且应以有效额度决定下一次操作。 | 502/503/504、零/正额度；反向预检源补丁后错误显示 auth，红 → 绿。使用本地 Response，真实账户及网关不在测试边界。 |
| #633 / #636 | `e9f11dca` | 同上，`first verified signed-in status` | 对无登录缓存后第一次验证出登录账号的操作，首次和重复检查应使用该账号额度。 | 无登录到有效账号的序列，生成零/正额度；反向源码后正额度也报 auth，红 → 绿。 |
| #633 / #636 | `e9f11dca` | 同上，`a quota precheck remains pending` | 对真实登出状态下重叠发起的额度预检，打开弹窗时不应提早完成，关闭或完成后才结束。 | 1–6 个并行请求，控制 onCancel/onSuccess；反向源码后在收到回调前已 settle，红 → 绿。 |
| #496 / #523 | `2804322c` → `eff3df18` | Bots `src/host/index.test.js`，`cold task actions reject` | 对任一仍有已落盘消息的 native inbox，重启后关闭任务和换分段均应拒绝且保留原数据。 | 生成 next-turn/next-step 挂起队列与长度；撤回两处冷态 inbox 判定后任务被错误关闭，红 → 绿。物理 DSH Host 重启仍由原桌面 E2E 覆盖。 |
| #496 / #523 | `1aea818f` → `eff3df18` | 同上，`task state advances only after the full native inbox drain` | 对关闭或换分段之前仍有待写事件的任务，写入失败应保留旧状态，持久化后才切换。 | 生成两动作和 1–4 条队列排空事件；撤回 flush 屏障后异常未阻止状态变更，红 → 绿。 |
| #493 | `967c48f4` | Hub `src/client/auth-gate.test.js`，`allows only one stalled poll` | 对超时前仍未回执的设备授权，不论服务端声明的轮询间隔和经过的 tick 数，最多一个 poll 请求在途，关闭授权时应中止请求。 | 生成 1–6 秒间隔和 2–5 个到期 tick，使用虚拟时间及持有的 HTTP Promise；反向 `use-omnimux-auth.js` 源补丁后出现重复请求，红 → 绿。 |
| #487 / #511 | `7f5030dd` | Hub `src/client/nav-rail.test.js`，`returning home from a business fullscreen` | 对 Home 将业务全屏恢复为 push 分栏的操作，无论宿主面板和导航栏谁先提交，次级栏必须展开且各发一次切换。 | 独立生成侧栏、面板 4/8/12ms 延迟和同步通知数，包含历史 12/12ms 和实测反例 4/12ms；恢复历史交接判断后出现额外折叠点击，最终版经模块加载钩子复测，反例 [4, 4, 1]，红 → 绿。 |
| #633 / #636 | `e9f11dca` | Hub `src/client/api-auth.test.js`，`unsuccessful verification preserves the account identity` | 对刚刚已知登录的账号，如果连续收到暂态验证失败，清除状态缓存但保留身份和代际；下一次确认同账户时没有身份切换事件。 | 生成 502/503/504 错误序列及随后一次有效额度回执；反向旧源码分类 hunk 后 502 执行了登出分类，红 → 绿。 |
| #579 / #589 | `d4596700` → `4e6d9377` | Bots `src/host/index.test.js`，`stopBot and deleteBot do not self-deadlock` 内新增生成检查 | 对跨 Bot 的挂起子任务，停止父任务或停止整个 Bot 必须在测试截止前返回，子任务和工作账本均应停止。 | 生成两种停止入口及原因，保持真实运行时队列；恢复旧 `await flushSettled` 位置后生成样本 task/Stop single task 在 2s 内未结束，红 → 绿。原工具和删除入口断言保留。 |
| #590 / #591 | `08642e41` → `5ae128c4` | Bots `src/client/group-chat-ui.e2e.test.js`，`initial room history merges earlier rows` | 对初次分页还在途期间到达的实时群消息，旧页回执后保留所有已见不重复消息并按顺序展示。 | 生成一至三条唯一实时行及抵达顺序，最后交付旧页；恢复旧覆盖合并后丢失 LIVE 5，红 → 绿。原群切换及真实 Electron/窄屏验收保留。 |
| #592 / #631 | `63dbe218` → `b1e266a2` | Bots `src/host/memory.test.js`，`closing the runtime aborts every pending bot summary` | 对 1–3 个并行 Bot 的未完成摘要请求，关闭运行时应中止每个活动 signal 后再等待清理。 | 生成并行摘要数，注入与 shutdown 分离的响应闩；反向 `memory.js` 补丁后出现未终止信号，红 → 绿。原单摘要永不回执和运行时有界清理用例保留。 |
| #498 | `38c7a452` | Hub `src/client/NativeRuntimeSetup.behavior.test.mjs`，`closing or cancelling a first-run dialog` | 对首启授权提示和授权失败弹窗，从实际渲染的关闭或取消控件结束后，登录按钮应恢复可点击且重新获得焦点。 | 生成提示/失败与关闭/取消的组合，明确把焦点移至即将消失的弹窗控件；在 esbuild 测试进程移除历史修复加入的 focus 调用后，登录按钮虽恢复但未获得焦点，红 → 绿。Modal 底层 Escape、遮罩和 Tab 循环仍由真实 Host 控件路径负责。 |
| #504 | `c5b2c3eb` | Hub `src/client/nav-rail.e2e.test.js`，`business 全屏即便缺 data-omnimux-left-collapsed` 内新增 18 种生成布局 | 对业务全屏中三个过期侧栏宽度、三个分屏最大宽度以及导航展开与折叠状态，面板必须从导航轨右缘正好填满到视口右缘。 | Chromium 对 18 种组合实际测量 DOM 边界，含旧样本 280px/1100px；esbuild 临时禁用业务全屏 CSS 规则并还原分屏宽度匹配后，历史样本 panelLeft=332px 而 railRight=52px，红 → 绿。原样本和交通灯间距断言保留。 |
| #487 / #511 | `7f5030dd` | Hub `src/client/auth-gate.test.js`，`access=cloud 异步鉴权恢复时仍接力保留 withForcedWorkbenchFocus` | 对同一次异步授权中排队的业务入口，每个回调只应恢复自己的 GUI 焦点，门禁外和普通回调没有残留强制焦点。 | 生成有/无 GUI 焦点的后续意图序列，分别控制账户状态与设备授权成功；模块加载钩子恢复 `makeIntent(opts)` 后，首个历史账户校验从 GUI 焦点变为 null，红 → 绿。 |
| #493 | `967c48f4` | Hub `src/client/NativeRuntimeSetup.behavior.test.mjs`，`unreadable model settings and rejected writes leave a recoverable first-run handoff` | 对初次设置仍在加载或不可读且已确认登录的用户，仅可提交有条件的写入。写入失败保留引导、重试和跳过，最终只续接一次。 | 生成两种读取状态、400/503 写入错误及重试/跳过。分别恢复 `!ready` 隐藏引导、`JSON.stringify({ mode: nextMode })` 无条件写入，首个历史场景在恢复控件、请求体断言上分别失败，恢复后通过。 |

#497（`a2a87466`）规格定义安装状态的文案及数字简化，已存在点击、扫描和保留请求状态的行为覆盖。#574 的打包目录隔离以及 #631 的 Electron 进程退出由桌面层跟进。上述 Bots 子提交可从 PR commits API 核实。当前区段存在以下保留项，原回归继续随现有测试运行。

- #493/#498 的 Host 键盘与真实授权仍在 NativeRuntimeSetup、LoginGate 和桌面用例覆盖。新增属性覆盖受控轮询、回调替换、弹窗作用域、退出焦点和设置读写失败。登录服务和授权实际交互未执行。
- #518 原生拖拽合成和 #524 桌面透明材质保持平台验收，表内 JSDOM 只证明挂载与变量，Chromium 测过 DOM 模拟、几何和双主题。
- #589 的 claim/turn 边界、排队和取消仍保留 Host 现有回归。#591 的群切换过期回执保留既有 `GroupChatView resets sending and loadingEarlier cleanly`，另有真实 Electron 处理和 390px 视口用例。#631 的 MemoryPanel 配置切换及过期加载仍由现有 E2E 覆盖。此处未对这些兄弟路径逐条生成并执行历史对照。
- #574 的模型推理档位、权限清空、Bot 弹窗切换为 PR 内对新增 M1 的评审修正，保留 M1 既有用例。#589–#631 同 PR 中新增功能评审修正与可复现的旧业务故障以来源证据为准。

#### 实测入口

- 在任务根目录运行 `node --test --test-name-pattern '<表内测试名片段>' <测试文件>`。私有逐项运行记录在任务临时证据目录中。
- 固定源码下，`nav-rail.e2e.test.js` 定向 Chromium 运行 5 项通过，涵盖首启 3 种窗口高度、全屏空隙、原生拖拽 DOM 模拟及 macOS 对齐。实际 Electron/网关/账号和人工视觉未运行。
- Hub 和 Bots 包现有 test glob 纳入表内各文件。最终 12 个定向非 Chromium 测试文件合计 317 项通过、0 跳过；另 5 个 Chromium 用例通过、0 跳过。追加的 #498 焦点与 #504 全屏几何分别执行历史对照，两项恢复后也通过。13 个改动文件与历史测试的语法检查全部通过。

### 浏览器、Viewer 与共享按钮

测试只改现有套件。历史对照使用任务工作树下的临时 `git archive HEAD` 夹具，写入同一份新增测试和对应的历史实现，断言失败后从 HEAD 恢复。所有对照使用隔离浏览器或临时文件与模拟数据。原运行用例继续保留。

| 工单 / 修复 | 既有回归与新增入口 | 性质与生成输入 | 撤回 / 恢复 |
| --- | --- | --- | --- |
| #432 / #519 `9e025676` | `omnimux-browser/tests/ux-overhaul-browser.test.ts`，`renders all inactive pairing states as localized notices with no actionable controls` | 对双语、空或有效形态 ID、过期/已授权/已取消渲染输入，显示对应状态且页面没有待决按钮。穷举 24 个状态组合。只验证渲染。 | 恢复修复前页面渲染函数，中文过期提示缺失断言失败；恢复通过。 |
| #432 / #519 `9e025676` | 同一套件，`keeps both pairing actions pending until their response and offers retry on transport failure` | 对中文与英文的批准/取消，用可控 Deferred 交叉 HTTP 500、503 与网络失败，共 12 组；请求未返回时两个按钮锁定一次，失败时可重试并显示真实错误。 | 历史页面只锁住触发按钮，第一处忙状态断言失败；独立撤回主动响应结果检查后，HTTP 500 仍走成功分支，可重试断言失败。只执行临时页面，fetch 全量桩定。 |
| #432 / #519 `9e025676` | `omnimux-browser/tests/ux-overhaul-browser.test.ts`，扩展原用例 `rejects malformed /ext/bridge-status payloads into unavailable error state and returns already-decided status for concurrent pairing tabs` | 对焦点刷新前的剪贴板请求，穷举成功/失败、请求返回在刷新完成前/后、刷新返回相同/替代地址的 8 组组合。旧回执不能显示已复制、触发备用选择或改写当前地址。 | #519 父提交的复制分支按旧行为接收同地址的旧回执。保留现有面板与刷新入口，分别撤回成功和失败的请求代次守卫。在受控刷新挂起时，旧成功给出“已复制”，旧失败显示备用复制；恢复各自通过。原固定异常回归保留，用 React commit 同步替换定时等待。 |
| #535 / #543 `bed1d207` | `extension/tests/actions-type-rich-text.spec.ts`，`uses one editor-owned input transaction for generated rich-text targets` | 对合法编辑区域与后代、不同初稿和新增文本、追加或替换，输入管道只提交一次，输入事件顺序正确，旁侧草稿不动。 | 历史 `actions.ts` 直接写入，`insertText` 调用次数为 0；恢复通过。jsdom 保留本地真实编辑器输入场景外的边界。 |
| #535 / #543 `bed1d207` | `extension/tests/panel-attachment-ref.spec.ts`，`sends only the Host attachment envelope` | 对有无文件名、不同尺寸、类型与 Session 的附件，RPC 载荷完整保留附件及其所属会话，客户端字段缺席。 | 历史 `MessageImages.tsx` 发平铺 `attachmentId` 导致载荷断言失败；恢复通过。 |
| #535 / #543 `bed1d207` | `tests/session-workspace.spec.ts`，`preserves explicit session locations alongside generated implicit creation requests` | 并发发送显式目录、显式 workspace、缺省及纯空白目录时，前两类保持原位置，其他共享一次默认工作区初始化。 | 历史 `session-workspace.ts` 对显式 cwd 调用了默认工作区创建；恢复通过。 |
| #535 / #543 `bed1d207` | `tests/remote-host-api.spec.ts`，`loads generated older history pages without opening a live follower` | 对会话 ID、合法翻页序号、页大小及 hasMore，分页保留记录且调用被动查询。 | 历史适配器打开 `session/follow`，失败于返回值断言；恢复通过。 |
| #535 / #543 `bed1d207` | `tests/remote-host-api.spec.ts`，`isolates every generated session follower and labels each live event with its session` | 对多个唯一 Session 的打开顺序和正反释放顺序，每个事件保持源 Session，打开其他 Session 不取消已打开的 follower。 | 历史适配器中第一个 follower 被中止（`[true,false]`）；恢复通过。 |
| #535 / #543 `bed1d207` | `tests/session-purge.spec.ts`，`preserves durable session data during pending cleanup and restores its archive on rejection` | 对存在不同数目会话文件的磁盘布局、cleanup 延迟成功或失败，等待期间保留文件，失败回退归档，成功只去掉会话数据。 | 历史清理未等候回调，先进入 settled；恢复通过。既有独立进程文件锁用例继续运行。 |
| #535 / #543 `bed1d207` | `extension/tests/open-tab-binding.spec.ts`，`preserves the visible tab through generated background opens` | 对同一会话绑定选项卡的前台、后台、省略 active 标志的一系列打开事件，控件指向新选项卡，且仅显式前台或默认前台操作改变可见标签页。 | 当前 helper 随 #543 新增，保留接口并移除后台分支，还原旧 index 的无条件前台绑定。后台事件将状态错误改成 following；恢复通过。 |
| #535 / #543 `bed1d207` | `extension/tests/panel-language.spec.ts`，`publishes each generated panel language selection to extension storage` | 对中、英、自动之间的选择序列，设置页 DOM 变化应写入扩展共享存储且和面板显式偏好一致。 | 仅移除 #543 加入的存储转发，旧面板只变本地语言，存储断言失败；恢复通过。 |
| #535 / #543 `bed1d207` | 同上，`keeps the worker locale current through generated cross-context updates` | 对于本地语言、sync 区和其他偏好的交错事件，后台语言按顺序消费自己的本地事件，忽略其他变化并可以注销监听。 | 恢复历史语言解析仅取宿主/浏览器而不读共享缓存，英文后台在收到中文设置后仍返回英文；恢复通过。 |
| #535 / #543 `bed1d207` | `extension/tests/panel-session-transition.spec.ts`，`preserves reader position through generated transcript updates` | 对不同视口、消息高度和 48px 跟随阈值两侧的读者位置，实际面板追加消息时按当前位置决定跟随，滚离底部应保留阅读位置。 | 恢复历史无条件滚动，49px 外的读者被强制拉回底部；恢复通过。滚动容器的用户原生滚轮几何仍靠浏览器现有验收。 |
| #535 / #543 `bed1d207` | 同上，`keeps generated question names accessible with a separate visible prompt` | 对有无副标题/详情且数量变化的问题，fieldset 的完整标题按顺序可访问，可见问题单独渲染，避免读屏器重复朗读。 | 历史 QuestionCard 把可见问题全部塞入 legend，使内容缺少独立提示或可访问姓名文字拼接；恢复通过。 |
| #535 / #543 `bed1d207` | `tests/session-deferral.spec.ts`，`replays the selected model across generated transient failures without duplicating a session` | 对不同暂态的模型拒绝/异常序列和冒泡到 TTL 前后的延迟，稳定保留待回放模型，禁止提前派发 prompt，成功后仅建一次真实会话。 | 撤回创建后的模型回放使首条 prompt 直接成功，未被模型选择故障挡住；恢复通过。 |
| #535 / #543 `bed1d207` | 同上，`keeps generated empty continuation attempts from materializing a blank session` | 对一至多次空白续写，临时会话都不建真实记录，下一条非空 prompt 只建一次。 | 撤回空续写守卫即使空操作直接物化并接受；恢复通过。新增 Continue 按钮本身在修复前没有同名入口，保留原面板交互用例。 |
| #535 / #543 `bed1d207` | `extension/tests/background-bridge-lifecycle.spec.ts`，`reconnects an evicted bridge when the existing panel saves a new ordinary endpoint` | 对当前设置页显式切换受支持的端点，驱逐后的连接只重开一个新 socket。穷举三个合成端点，各自使用独立的 FakeWebSocket 夹具和虚拟时钟。 | 撤回面板保存设置时重置驱逐状态的修复，三个端点都没有新 socket。恢复后 3/3 通过。隔离每个模拟后台的重试计时器，保留原配对和端口切换断言。实际第三方端点未实测。 |
| #558 `ba00910d` | `extension/tests/content-context-invalidated.spec.ts`，`stops forwarding selections exactly at the invalidating Chrome callback` | 生成失效前后选中文本事件数量与受控 300ms 事件节拍，Chrome 失效时撤销订阅，后续无发送。 | 把拆出回调的发布逻辑恢复为原入口直接 `chrome.runtime.sendMessage`，捕获同步失效异常；恢复通过。 |
| #558 `ba00910d` | 同上，`keeps the companion absent for every unusable Chrome entry URL` | 对 ID 仍在/失效、取入口 URL 时报错/返回 invalid URL 的四个组合，挂件不插入 iframe。 | 历史 `fab-companion.ts` 抛出 Chrome 失效异常；恢复通过。原媒体、监听器、语言、社媒分支继续回归，真实扩展热重载由 Chrome 集成边界提供。 |
| #568 / #569 `4b62ad41` | `tests/session-deferral.spec.ts`，`keeps provisional skills available throughout permission changes and replays the last choice once` | 对技能子集、合法预设改动序列、并发初次提问，临时会话能读取技能而不物化，最后预设随一次物化成功回放。 | 两次单因素对照。历史会话实现返回首个预设请求失败；单独恢复空技能分支也因技能目录错误失败；分别恢复通过。 |
| #568 / #569 `4b62ad41` | `extension/tests/panel-session-transition.spec.ts`，`lets an empty provisional panel open its icon picker and change each admitted preset` | 对普通初始预设 `read-only`、`workspace-write`，空白临时会话可点击图标并选择另一个预设，未发送 prompt。 | 历史 `App.tsx` 仍显示文字胶囊（例如仅可查看），断言失败；恢复通过。原静态暗主题背景作用域检查与既有 320/400 宽度验收保留。 |
| #573 `ce847dac` | `extension/tests/twitter-copilot-detached-anchor.spec.ts`，`keeps generated reply completions scoped to the composer selected before the request` | 对两个回填入口、不同编辑器顺序、按钮卸载、文本框替换及关闭，区别原编辑器与剪贴板落点，旁侧原文不变。 | 历史菜单不传捕获目标，原编辑器文本仍空；恢复通过。 |
| #573 `ce847dac` | 同上，`localizes every generic gateway failure spelling and preserves diagnostic messages` | 对双语、通用响应大小写及空白组合，生成失败文案本地化；特定诊断原样回传。 | 历史 formatter 直接显示通用原始英语错误；恢复通过。 |
| #538 / #540 `2ae0cfc1` | `dsh-ui-kit/src/button/Button.layout.test.js`，`chooses the label layout from visible element children through fragments` | 对空位、文本、普通元素、Fragment 嵌套、加载与图标状态，只有两个以上元素使用多元素布局，顺序原样。 | 历史已构建组件无多元素 label class，断言失败；恢复通过。 |
| #538 / #540 `2ae0cfc1` | `dsh-ui-kit/src/button/Button.layout.e2e.test.js`，`keeps generated composite card content in the button layout in Chromium` | 对不同主题、卡片宽度和子项数，原生 Chromium 中每项左边齐平并保有行间距。 | 同一历史构建产物左边缘/间距断言失败；恢复通过。 |
| #635 / #641 `b207ad97` | `omnimux-viewer/src/media-viewer/session-highlights-lineage.e2e.test.js`，`generated preview errors stay with the affected asset and long prompts fit their drawer` | 对图片/视频的失败媒体与不同主题及视口，卡片及抽屉显示加载失败占位；换到可用资产时显示真实预览。 | 分别撤回画廊和抽屉的渲染错误回调，两次均在本端占位断言失败；恢复通过。 |
| #587 `eec5806e` | 同上 | 对视频角标和长无空格提示词，变动亮暗主题/宽窄视口时，角标填充不透色，提示词及内容边界不溢出。 | 只恢复旧角标 Token 得到半透明背景并失败；只恢复旧提示词命名及布局，宽度断言失败。恢复通过。移除原夹具全局 `box-sizing` 重置，既有 Chromium 验收也通过。 |

#### 执行记录

- `corepack pnpm --filter omnimux-browser test`。追加前完整套件 Host Vitest 413 项通过，Node 回归 48 项通过，扩展 Vitest 1924 项通过、1 项既有预期失败。追加后完整命令 Host Vitest 415 项通过，Node 回归一项既有轮询注册断言失败并停在扩展前。最终独立复跑完整 Node 回归 48/48、扩展 Vitest 1930 项通过及 1 项既有预期失败。Node 轮询注册与一个既有异步状态断言在并行负载的尝试失败，顺序复跑通过。新增属性、既有用例追加的 8 组焦点刷新输入及 32 个历史对照均分别达到预期。最后一次完整 Node 回归 48/48。
- `node --test plugins/packages/dsh-ui-kit/src/button/Button.layout.test.js plugins/packages/dsh-ui-kit/src/button/Button.layout.e2e.test.js plugins/plugins/omnimux-viewer/src/media-viewer/session-highlights-lineage.e2e.test.js`。macOS 实际本机 Chromium 与组件结构共 9 项通过，0 跳过。组件宿主图标 stub 会输出既有警告。
- 扩展 `tsc -p tsconfig.json --noEmit` 基线源码仍报错，错误定位在基线未改动的文件。
- #543 中的本机真实 Host 协议与第三方原生编辑器行为继续保留原集成用例。本轮追加验证覆盖 Tab affinity、双向语言同步、面板滚动、问题提示、模型回放、空续写保护和设置页重连。旧 Host 协议、跨真实服务及原生 Chrome 场景仍依赖原集成回归。#519 设置区现有回归继续保留，追加 8 组受控焦点刷新和旧剪贴板回执组合。安全守卫沿用原防御回归。
- #499 的历史面板清理删除已经退役的产品路径；当期没有新的运行修复。#539 / #546 是推文分流及展示设计，#549 / #550 是新增输入工具与菜单能力。#561 调试入口属新增能力。Viewer #641 视觉重设覆盖宽窄布局原始验收，当前任务聚焦已知预览失败；其余样式与操作原用例保留。


### Workflow、Clip、Video、Inspiration

| Issue / PR / 修复提交 | 属性和生成器 | 现有回归与新增覆盖 | 历史对照 |
| --- | --- | --- | --- |
| #507 / #508 / `9685f9ed` | 对不同剪口数量和递增时间戳，末段结束值应缺席，其余段的结束值应为下一切点。穷举 1/2/5 个切点与 0.25/1.5/3.25 秒间距。 | `omnimux-video/src/engine/capabilities.test.js`，保留原 FFmpeg 输出例。 | 只撤回 scene capability 行为，新属性在末段多出 `end: undefined` 处失败，恢复通过。 |
| #507 / #508 / `9685f9ed` | 对合法分析、反推数据和不同缺省选项，注册工具的输出应完整往返 JSON，保留有效字段。穷举分镜数、jobId、目标路径、附录，有历史额外 undefined 和 -0。 | `omnimux-video/src/understand/understand.test.js`，同一 Cordis 工具注册入口和 mock headlessSkill。 | 撤回处理器和工具包装的 #507 实现，新增属性在注册分析输出不能往返 JSON 处失败，恢复通过。真实模型无需参与序列化验证。 |
| #507 / #508 / `9685f9ed` | 对稳定节拍的压缩 PCM，Tempo 应距真实周期不超过 4 BPM，置信度大于 0.4。穷举 104/128/140 BPM、三档背景电平和 mono/left/right 三种声道位置。 | `omnimux-clip/src/client/native-live.test.js`，生产 BeatDetectionEngine，保留原 clip_analyze 工具回归及静音、噪声、非法缓冲用例。 | 换回旧检测引擎，140 BPM 反例报告 120 BPM，恢复通过。合成 PCM 证据不涉及解码器或真实音乐。 |
| #507 / #508 / `9685f9ed` | 对右键和更多菜单的禁用存配方项目，靠近图标、正文和行尾位置都应命中 Tooltip 包装元素。穷举两菜单、亮暗、英中和 640/1100 宽视口。 | `omnimux-inspiration/src/client/recipe-hint-hitarea.e2e.test.js`，本机真实 Chrome 命中测试，复用 CI 浏览器探针，一次启动测两个独立视口；使用真实菜单组件与样式，保留 `card-context-menu.test.js` DOM 回归。 | 撤回 JSX / CSS 修复，640px 中文亮色右键菜单的两侧命中失败，恢复通过。浏览器命中证据不涉及物理鼠标和桌面壳。 |
| #432 / #519 / `9e025676` | 对关闭重开的 RivalImportDialog，旧分类失败到达后，新会话 URL 应保留且没有旧错误。穷举 1/2 次关闭重开与 HTTP/Promise reject，受控 Promise 延迟。 | `omnimux-inspiration/src/client/ux-overhaul-inspiration.test.js`，保留原分类、已提交导入、菜单焦点、Toast、草稿和 Done 状态路径。 | 撤回 RivalImportDialog 实现后，旧分类失败显示错误反馈，恢复通过。本新增属性覆盖分类返回，后台已提交导入由原回归覆盖。 |
| #547 / #548 / `017cab75` | 对合法本地视频路径和受支持虚拟引用，两种注册工具都应向 Hub 提交唯一的解析后本地文件。穷举 Inspiration 三种引用格式、Asset ID 和真实临时文件。 | `omnimux-video/src/understand/virtual-reference.test.js`，Guarded Cordis 座席和真实文件，保持上下游现有安全契约。 | 旧 pack-video 拒绝虚拟输入并报 video path must be absolute，恢复通过。第三方推理与实际存量数据只在正常独立验收覆盖。 |
| #567 / #571 / `fe48c2de` | 对饱和且阻塞的视频批次，合法短任务应在释放视频前完成。生成 4–7 条视频和 1–6 条不同类型的图片/音频/文本任务，固定历史种子和样本。 | `omnimux-workflow/src/workflow/seam/modalityConcurrency.test.mjs`，实际生产 Host gateway seam；保留原限流/backoff、取消队列用例。 | 隔离编译时还原旧共享 semaphore 和旧默认上限 2。最小反例为 4 条阻塞视频与一条图片任务，旧版图片未完成，恢复通过。无真实第三方配额或网络。 |
| #584 / `c4bb9507` | 对可选词级和句级时序，verbose_json 按输入顺序保留合法项，其他格式保持基础信息。穷举格式、时序有无、不同词数，并混入倒序项。 | `omnimux-workflow/src/workflow/routes/speechToTextRoutes.test.mjs`，真实 dispatcher 与临时工作区，mock Hub。 | 隔离编译旧 STT service，首条 verbose_json 的词级/句级时序丢失，恢复通过。真实模型和客户端上传协议另验。 |
| #600 / #612 / `14f2ccbd` | 对旧工程已保存的变速曲线、音高修正、冻结帧，打开工程后应恢复等值的运行引擎状态。穷举速度、音高修正开关和冻结有无。 | `omnimux-clip/src/client/native-live.test.js`，真实 ProjectStore.loadProject / SpeedEngine；保留 `src/live/headlessEdit.test.js` 中的编辑、重读示例。 | 撤回 store-helpers 动画还原实现，旧版返回空速度曲线，恢复通过。本属性只证明载入引擎状态，实际成片音视频时间还需要原导出验收。 |
| #607 / #616 / `1b3520b9` | 对逆序排列的有向链，点击真实整理按钮后每条边都应向右，一步撤销恢复所有位置。穷举 2/3/5 个节点与正反顺序。 | `omnimux-workflow/tests/historical-canvas-properties.test.mjs`，真实 CanvasEditor / Zustand / ReactFlow 与 DOM 点击，保留既有 `planDagTidyLayout.test.mjs` 的分组/孤立节点测试。 | 只换回旧 handleAlignGrid 以数组顺序平铺的实现，旧版首条边坐标逆向，恢复通过。JSDOM 无视口布局和物理输入。 |
| #632 / #637 / `45cccff8` | 对合规、越界或空白的缩放输入，失焦时只有可见比例改变才执行一次 clamp 后缩放。穷举三种当前比例和九种输入。 | `omnimux-workflow/tests/canvas-ui-craft-alignment.test.mjs`，真实 HeaderControls 的 focusout，保留按键及布局旧用例。 | 换回旧 HeaderControls，100% 下输入 10 后失焦，旧版未缩放，恢复通过。窄屏参考 banner 与视觉设计仍走原浏览器覆盖。 |
| #647 / #648 / `250127e1` | 对超额提交的渲染任务，最多启动配置数，探针还能完成，释放后全部 drain。生成 1–4 槽、1–5 个额外渲染、1–3 个探针，保留历史 2/8/1。 | `omnimux-clip/src/media/mediaRegression.test.js`，真实 runControlled 和假子进程。 | 只撤回 runControlled 的 acquire/release 后，历史 8 项在 2 槽上都启动，恢复通过。真实 FFmpeg 进程和视频导出留给 media/live。 |
| #647 / #648 / `250127e1` | 对连续解码挂起或时钟继续前进但画面停住，达到阈值只升级一次且停止重复重建。按不同挂起类型和虚拟 tick 数穷举。 | `omnimux-clip/src/media/mediaRegression.test.js`，通过真实 startFrameWatchdog 的虚拟 interval。 | 换回旧 startFrameWatchdog 后，解码挂起第三次仍调用 rebuild，恢复通过。真实 GPU、解码器、PlaybackGate 的实际争用路径仍保留相关回归。 |
| #653 / `e9c63def` | 对选中的文本/视频节点，缺省或历史 outputCapabilityId 都不应渲染被下线的 picker。穷举 2 类节点与两种历史字段状态。 | `omnimux-workflow/tests/historical-canvas-properties.test.mjs`，真实 MaterialNode 及 DOM 输出，保留既有静态回归。 | 只恢复旧 MaterialNode，旧版渲染了输出 picker，恢复通过。此属性覆盖渲染；连线交互仍由原图测试负责。 |
| #432 / #519 / `9e025676` | 对现有热门、最新、收藏、播放量筛选，简体中文和英文都应给出显示词条。穷举两个 locale 与四个筛选键。 | `omnimux-inspiration/src/client/ux-overhaul-inspiration.test.js`，同一产品 locale 表，既有精确翻译断言保留。 | 模块加载替换为历史 locale 表后，缺 `zh sort.views` 失败，恢复通过。现有菜单/筛选回归承担真实筛选行为。 |
| #432 / #519 / `9e025676` | 对标为已处理后暂时把该卡筛出、再读到写入前快照的次序，当前的已处理态保持到权威读取接手。改变写入回执相对筛选返回的顺序与旧读取票据。 | `omnimux-inspiration/src/client/ux-overhaul-inspiration.test.js`，真实 RivalAccountsPanel + React DOM，替身提供可控写入。 | esbuild 加载旧面板，筛选回程展示未处理旧态失败，恢复通过。原测试保留新加入的取消已处理、错误回滚和服务端入库边界。 |
| #432 / #519 / `9e025676` | 对不同语言下完整或受保护的复刻动作结果，Toast 始终按操作状态决定 role 和告警图标。生成 zh/en 与成功/附件满/草稿保护，成功文案含 `@error_studio`。 | `omnimux-inspiration/src/client/ux-overhaul-inspiration.test.js` 的既有 CTA 反馈回归增加状态矩阵。 | 恢复历史 Toast JSX 后附件满返回 status/打钩而非 alert，恢复通过。React DOM 提示未进行辅助技术读屏实测。 |
| #432 / #519 / `9e025676` | 对有效带时长的参考视频，选择后剪辑抽屉初始区间从 0 至不超过真实时长的正数。生成 0.003/0.08/2.125/18.47 秒来源，检查实际输入框。 | `omnimux-inspiration/src/client/ux-overhaul-inspiration.test.js` 的既有元数据回填回归增加范围生成；保留延迟 loadedmetadata、手动编辑、草稿关闭确认回归。 | 只恢复旧 trim 默认值代码，0.003 秒样本显示两个空输入框失败，恢复通过。时长由生产形状的素材对象提供，真实解码依赖另验。 |
| #649 / #650 / `618be807` | 对有/无既有区间的剪辑设置与清除后撤销/重做，项目区间与播放器边界应同步恢复。生成空区间与两组非空区间的六个不同状态转换。 | `omnimux-clip/src/client/native-live.test.js`，正常 clip edit、真实 ProjectStore.undo/redo 与 Timeline Store；保留 shadow draft 单步撤销原回归。 | esbuild 变体只移除历史 `commitEditSnapshot` action/inverse 的 loopRange 参数，旧版首次撤销后播放器边界停在新版，恢复通过。 |
| #432 / #519 / `9e025676` | 对已有保存基线但刚编辑过的剪辑草稿，不论点关闭或按 Escape，都先确认。继续编辑保留输入，放弃后重开恢复保存值。穷举关闭入口和决策。 | 在 `omnimux-inspiration/src/client/ux-overhaul-inspiration.test.js` 原 `guards dirty creation draft close` 回归内挂实际 PreviewModalLayer/Drawer DOM。 | 隔离编译替回原直接关闭逻辑，脏草稿点关闭不显示确认弹窗，恢复通过。实际原生 dialog 顶层焦点仍需桌面验证。 |
| #432 / #519 / `9e025676` | 对普通、配额耗尽、刷新中的 TikTok 账号及仅支持浏览器更新的平台，打开菜单应将焦点放到可用刷新动作。穷举四种组合，实际读取 activeElement。 | 在 `omnimux-inspiration/src/client/ux-overhaul-inspiration.test.js` 原 `moves keyboard focus onto browser update` 扩展组合，真实 RivalAccountColumn 和原 React DOM Button fixture。 | 隔离编译历史 RivalAccountColumn，TikTok 配额耗尽时把焦点放到删除，恢复后通过。JSDOM 覆盖组件焦点合同，宿主原生键盘路径另验。 |
| #432 / #519 / `9e025676` | 对已提交但用户离开旧弹窗的内容导入，200/202 回执应由当前回调作为后台结果接收一次，失败回执应无可见影响，下一会话不关闭。交叉生成回执在重开之前或之后到达，以及 200、202、502、Promise reject 四类结果。 | `omnimux-inspiration/src/client/ux-overhaul-inspiration.test.js` 新属性走真实 `InspirationInlineImportDialog` 的 URL、失焦分类、提交按钮和延迟 I/O，保留原整页后台轮询示例。 | 隔离编译 #519 前的组件，202 历史用例回调记在原会话且缺 `background: true`，恢复后八种序列通过。实际服务入库与后台任务落盘维持独立验收边界。 |
| #647 / #648 / `250127e1` | 对阻塞在播放闸门的合法渲染请求，主动取消、调用方 AbortSignal 或关闭缓存后，等待失败均返回 canceled，且无渲染帧与错误文案；未取消的等待失败继续返回 failed。穷举完整/子区间和四种停止方式。 | `omnimux-clip/src/media/mediaRegression.test.js` 的 `syncs useTimelineStore playback/scrub with sharedPlaybackGate and cancels gated RenderCache cleanly` 扩展，使用真实 RenderCache/PlaybackGate、内存分块存储和假编解码器。 | 仅在隔离 esbuild 变体加载修复前 render-cache-engine.ts，完整区间主动取消仍返回 failed。恢复后八种组合通过，全文件 Node 24 共 9 项通过。 |

#### 未转换的已知边界

- #519 的真实后台入库、平台网络与显示文案微调保留既有覆盖。生成测试验证已提交请求的 200/202/502 回执和异常返回相对关闭、重开的顺序；整页轮询仍有原隔离服务回归。
- #648 已生成验证 PlaybackGate 阻塞时的取消/失败状态。原生 GPU/WebCodecs 与实际后台前台争用保留原回归，真实负载尚未回放。
- #637 中窄屏横条、预设弹层、浮动工具栏多为设计调整。保留 `canvas-ui-craft-alignment.test.mjs` 的布局和行为断言。
- #618 / #621 安全修复保留既有防御性测试，不生成攻击输入或恢复漏洞。

#### 执行结果

- 固定源码使用 CI 同版本 Node 24.22.3 实跑。Clip/Video 129 项、Workflow 31 项、Inspiration 25 项通过，合计 185 项，0 失败、0 跳过。Inspiration 使用 package CI 自带 deny-network，浏览器几何 probe 在本机 Chrome 运行。没有外部服务或模型请求。
- Workflow 的新增 tests/*.test.mjs 和 Inspiration 的新增 src/client/*.e2e.test.js 均命中相应 package.json 现有 test glob。
- 添加属性之外的旧断言均保留。改动的既有文件经 inspectTestStandardChange 与 git diff --check。
- #507 的真实 Chrome 探针在一次并发本地运行中已写出 640px 几何结果，但 Chrome 退出监控器超时并返回 2，该轮计为失败。单独以 Node 24 重跑，两个视口均通过，Chrome 正常退出。
- #507 在共享 Chrome 探针使用独立的 640px、1100px iframe，内层保留 Chrome 默认盒模型。最终修复版双视口通过。历史版首次探针超时后由有界重试完成，在 640px 中文亮色右键菜单命中断言失败。

### 社媒、素材库和产品库

各行在同一个测试入口先跑修复版、撤回对应生产逻辑并检查业务失败、恢复修复再通过。原修复提交列在 PR 后。生成输入均含历史样本。

| 工单 / PR、提交 | 属性与生成器 | 回归入口 | 撤回修复的观察 |
| --- | --- | --- | --- |
| #622 / #627 `5151f973` | 对含合法组标签的新建及更新请求，只有项目字段改变 PiBrowse 项目归属。生成四种项目字段别名、组标签和既有项目。 | `omnimux-social/src/engine/login-chain-fixes.test.js`，`#627 project property`。原另有 start_login 和 bind_profile 联合回归。 | 恢复旧 group 别名后，生成的新建账号归入 `default` 项目，预期为空。恢复通过。 |
| #622 / #627 `5151f973` | 对新建、更新、绑定代理或明确指定 locale 的合法请求，只有无代理且未明确配置的新账号继承宿主默认值。生成创建模式、代理、空值与时区语言对。 | 同上，`#627 locale property`。 | 撤回默认时区时新建无代理没有时区。恢复通过。 |
| #622 / #627 `5151f973` | 对新容器发起的互动登录，启动预算容纳上游慢探针，导航走浏览器标签页操作；调用方要求完整加载时走同步导航。生成前台后台和目标路径。 | 同上，`#627 navigation property`。原另有 forceReauth、占位标签和浏览器级消息回归。 | 分别撤回超时与非阻塞分支，首次调用缺 45 秒预算，或调用了同步页面导航。两次恢复均通过。 |
| #622 / #627 `5151f973` | 对已绑定容器的日常重登，同一容器应被复用，清理空白标签页的旧 CDP 会话后只从新登录页开始轮询。生成平台、已绑定账号及两种已运行 IPC 响应。 | `omnimux-social/src/engine/login-chain-fixes.test.js`，`#627 reauth property`。原占位页筛选用例保留。 | 恢复旧容器判定会抛 already open，撤回旧会话释放会错误轮询空白标签。两次恢复均通过。 |
| #622 / #627 `5151f973` | 对已识别的陈旧 CDP 会话错误，首次探查即释放旧会话，下次附着后可完成账号导入。生成跨源会话消失、WebSocket 已关闭、Target 脱离。 | 同上，`reconnects CDP session when cross-origin navigation invalidates session (-32001) and completes auto-import`。 | 撤回立即丢弃陈旧会话分支，后续通用重试仍会通过，但旧会话被访问两次而非一次。恢复后一次且导入完成。 |
| #593 / #594 `ad1870dc` | 对有合法端口记录的已启动容器，打开页面应读该容器的页面，IPC 未返回端点时应从该容器记录恢复端点。生成 profile ID、端口、浏览器 ID 和前后台。 | `omnimux-social/src/engine/pibrowse-fixes.test.js`，`uses page.read IPC instead of pages.list, defaults cdp=true, reuses running profiles, and resolves DevToolsActivePort`。 | 将页面读取退回旧 IPC 方法后页面列表是空的。恢复通过。 |
| #615 / #619 `6160c05e` | 若配置、托管、迁移或独立安装目录存在合法代理程序及 Core，按该优先顺序选出已装运行时。生成不同来源的目录文件存在性。 | `omnimux-social/src/engine/runtime-bootstrap.test.js`，`#619 property`。既有原生启动注入、单次安装和并发启动用例保留。 | 移除独立安装自动就绪分支，只装独立版本被识别为未安装。恢复通过。 |
| #638 / #640 `dfe3a02c` | 对调用前已在线随后离线的 sidecar，upsert 只恢复一次，持续离线必须返回错误。生成 0 至 3 次离线。 | `omnimux-social/src/engine/sidecar-recovery.test.js`，`#640 recovery property`。原 Unix socket 同路径回归保留。 | 去掉 upsert 的有界重试，当场得到 sidecar-offline，未恢复。恢复通过。 |
| #638 / #640 `dfe3a02c` | 对完成至少一次正常探查后永久丢失浏览器的登录流程，应在原超时前结束为已取消并设置完成时间。生成失去 sidecar、关窗、删除实例及发生前的正常探查次数。 | 同上，`terminates stalled login-flow polling cleanly when sidecar goes offline or user closes login browser window`。 | 按旧轮询逻辑移除提前终止和离线判定，流程停在等待登录而非已取消。恢复通过。 |
| #638 / #640 `dfe3a02c` | 对一批旧世代的正常 upsert 请求，其迟到的离线失败不能使已恢复的世代失效，明确停止后旧登录也不能继续附着。生成 1 至 4 个挂起请求和正逆回执顺序，以 Promise 控制恢复时点。 | `omnimux-social/src/engine/sidecar-recovery.test.js`，`#640 generation property`。原 socket 与子进程代理回归保留。 | 分别撤回世代比较和调用方传递的世代，替代世代被迟到结果误换。撤回停止检查，继续附着错误成功。三次恢复均通过。 |
| #494 `ef6fbb94` | 同 revision 的卡片应跟随磁盘封面状态改变，等价适配结果维持行引用。生成文件存在、删除和重写的状态序列。 | `omnimux-products/src/client/stage-data.test.js`，`#494 cover property`。 | 恢复每轮都替换快照的旧行为，等价行引用不同。恢复通过。 |
| #494 `ef6fbb94` | 保存和显示商品 Tab 后，新快照应持续可见，即使旧轮询随后返回。生成触发动作与新名称，通过 Promise 控制响应。 | 同上，`#494 refresh property`。 | 撤回请求身份校验后，旧名称覆盖刚保存的名称。恢复通过。 |
| #432 / #519 `9e025676` | 对可编辑的多行策略字段，输入阶段应保留空格和换行，失焦后显示规范化后的列表。生成中文、英文和 emoji 行及不同前后空白，通过挂载生产组件触发 input 与 focusout。 | `omnimux-products/src/client/ux-overhaul-products.test.js`，`#519 draft property`。 | 恢复由已规范化列表驱动编辑值，尾部空格和换行被剥离。恢复通过。 |
| #432 / #519 `9e025676` | 已取消的商品导入应返回 499，过时的媒体应未登记到草稿。生成预取消和导入中取消、商品种类及 URL，以受控回执验证。 | `omnimux-products/src/http-routes.test.js`，`#519 abort property`。 | 分别撤回预检查与完成后检查，两种路径都返回了 200。恢复通过。 |
| #432 / #519 `9e025676` | 对带合法 artifact ID 的入库请求，应复制对应字节且同 ID 重试只生成一条。保留真实形态 PNG 签名，生成少量字节差异，通过真实库与生成物登记。 | `omnimux-assets/src/http-routes.test.js`，`#519 property`。 | 路由恢复成直接新增空文件条目，断言实际文件数 0、期望 1。恢复通过。 |
| #432 / #519 `9e025676` | 对单文件夹素材，处于自动打开的根目录时点击一次返回应退出素材。生成文件夹标签、ID 和界面语言。 | `omnimux-assets/src/client/ux-overhaul-assets.test.js`，`#519 folder property`。 | 按旧逻辑清空目录内部状态，外层退出次数 0、期望 1。恢复通过。 |
| #432 / #519 `9e025676` | 生成记录页关开后，两个重叠请求中的旧结果不可覆盖最新成功列表。生成完成顺序、旧结果成功或失败、最新标题。 | 同上，`#519 generations property`。 | 撤回结果提交前的序号检查，旧列表覆盖新结果或过期错误进入更新后的页面。恢复通过。 |
| #432 / #519 `9e025676` | 对单项或批量删除选择，双语确认框应准确显示名称或数量，按钮只触发各自的操作。生成界面语言、1 至 12 项、包含特殊字符的素材名称及确认、取消动作。 | `omnimux-assets/src/client/ux-overhaul-assets.test.js`，`#519 removal property`。原单项、批量及 fallback 断言保留。 | 分别恢复旧词条、完整旧标题及旧说明后，渲染词条名、含 $& 的名称被替换成占位符、批量数量缺失。三次恢复均通过。 |
| #529 `a4dfd7f1` | 非空导入在写入或发布环节失败时，调用者持有的文件描述符继续可读。生成字节及失败阶段，真实读取原句柄核对内容。 | `omnimux-assets/src/ingest-fd-ownership.test.js`，`#529 property`。另保留文件描述符槽位复用的原生回归。 | 撤回借用 fd 的底层闭包保护后，写入失败触发下一次读取 EBADF。恢复通过。 |
| #604 / #605 `a4e76177` | 对自动命名的不同目录资产，相同超长或带斜杠名称仍可生成有效、互异的本地名字，重复保存保持同一来源和 ID。生成 39、40、41 附近长度、中英和 emoji 前缀、同名数。 | `omnimux-assets/src/cloud-catalog.test.js`，`#605 property`。 | 旧名称直接入库时因斜杠受拒。恢复通过。 |
| #604 / #605 `a4e76177` | 对保存公共目录的任意重复顺序，每个实际创建的素材只广播一次创建。生成三个合法目录条目的重复保存序列。 | `omnimux-assets/src/http-routes.test.js`，`#605 property`。 | 撤回变更广播后已入库但事件为空。恢复通过。 |
| #623 / #624 `683a99d0` | 对非空受支持音频，GET 只返回请求字节，HEAD 返回同样的区间头且无实体，越界区间返回 416。生成 MIME 后缀、大小写、字节和普通与后缀范围，经真实 HTTP 路由执行。 | 同上，`#624 property`。既有 library/artifact 两入口、媒体模态框交互 E2E 夹具保留。 | 分别撤回请求透传和 WAV MIME，206 变成 200 或 400。恢复通过。 |

#### 原用例与平台边界

- #627 的 forceReauth、浏览器级 Target 协议及占位页筛选原例仍在 `login-chain-fixes.test.js`，#640 迟到 IPC 失败与恢复后的世代隔离另有 Unix socket 原例保留在 `sidecar-recovery.test.js`。属性生成使用固定顺序的模拟 IPC 与 WebSocket，可核对状态和命令；真实 PiBrowse Core、Chromium 进程切换、15 秒网络探查和实账号登录仍需隔离运行证据。
- #619 的 FURY_CORE 启动传递由 `runtime-bootstrap.test.js` 中真实临时目录和 stub 子进程覆盖，当前属性验证文件发现和优先级；主机真实安装发现和子进程生命周期留给原始验收。
- #529 原测试依赖操作系统尽快复用刚释放的 fd 槽位。新属性覆盖已借用句柄在成功入参配失败写入／发布时仍可读，原错误发布后对复用槽位的回归仍在。
- #624 的卡片、目录钻取、生成物弹窗、切换停止和错误占位由 `media-preview-modal.e2e.test.js` 保留。此用例使用 JSDOM 和实际 HTTP 服务器；真实 Chromium 解码、时间轴 seek、平台音频输出需实际运行。#605 的顶栏提示、暂停和跳转高亮保留 `cloud-favorite-jump.e2e.test.js` 的 JSDOM 状态路径，真实主题和布局属原 PR 的交互证据。
- #519 商品导入取消的真实浏览器启动、代理关闭、截图回滚和 Hub 迟到结果已保留相关 `http-routes.test.js` 及 `ai-analysis.test.js` 例。新增属性在 HTTP dispatcher 核查取消与登记的因果，当前过期工作仅用模拟下游。删除确认框的提示与按钮通过 JSDOM 中的实际 AssetsStage 验证，素材持久删除和真实菜单几何仍由原用例覆盖。
- #556（`7b10c15b`）原 ConnectModal 随 #583（`b439e48f`）退役；该卡片窄宽布局原验收证据留在 PR。#532（`9f38fb72`）的旧账户、发布、PiBrowse 插件也由该提交移除，保留历史规格 `specs/ux-overhaul-ops.spec.md` 的原入口清单。#602 的退役物化由工具链分工覆盖。

### 运营与跟爆选品

以下修复源于 #432 的 PR #532（`9f38fb72`）。正常基线与逐项历史对照均运行已有两份 JSDOM/React 用例文件。对照阶段只撤回对应行为的实现差异，保持模块导入和其余修复并在下一轮恢复源码。

| 缺陷 | 一句属性与生成器 | 历史对照 |
| --- | --- | --- |
| 数据分析在无效报表仍可筛选或导出，在缺账号时仍可同步 | 对拒绝、无账号、无数据、失败与正常数据，在双语渲染中仅正常报表启用导出与筛选，缺账号或无授权时禁用同步。生成五种真实响应形态和双语。 | `omnimux-analytics/src/client/ux-overhaul-analytics.test.js` 的 `the legacy analytics stage`。分别撤回阻断与同步控制，失败报表出现筛选或未授权可同步；恢复后均通过。 |
| 数据分析提示展示原始出错细节 | 对带任意后端细节的空态与异常提示，界面应给本地化恢复消息，用户点击后调用对应动作。组合状态、控件、双语及两种普通后端错误。 | 同文件 `legacy analytics uses localized`。分别恢复旧空态和 banner 的 detail 渲染，各自触发错误文本泄露断言；恢复后均通过。 |
| 英文分析图表分档展示中文 | 对支持的节奏分档，图表标签按输入顺序使用所选语言。生成全部三个分档的正反顺序及双语。 | 同文件 `all legacy analytics cadence`。旧标签表在英文输出缺失预期标签；恢复后通过。 |
| 三闸提交阻塞 | 对排队和任一三闸运行阶段，创建应立即返回任务并允许对同一 ID 停止。生成排队至 G3 四种阶段、逐例触发估算、创建与停止。 | `omnimux-tiktok-selection/src/client/ux-overhaul-tiktok-selection.test.js` 的 `every running gate`。旧提交发送 `awaitCompletion: true`，公开请求契约断言失败；恢复后通过。 |
| 选品库重置未立即重新取数 | 对任意已输入查询，重置应立刻请求同一视图且清除查询。生成素材/选品两种视图与双语自由文字。 | 同文件 `clearing library query`。撤回立即加载后观察到请求数 0，预期 1；恢复后通过。 |
| 延迟请求覆盖较新的选品结果 | 对多次并行查询，只有最新请求可更新可见结果。生成三个有序请求和三种响应交错，逐个结算并断言当前列表。 | 同文件 `late library responses`。撤回序号守卫后，较旧结果覆盖当前列表；恢复后通过。 |
| 停止成功后旧轮询反写运行状态 | 对三闸运行的任务，在停止完成后到达的旧响应应保留已停止状态。使用虚拟轮询和受控响应，生成三个历史运行阶段。 | 同文件 `a stale task poll`（含原 G2 样本）。撤回轮询提交守卫后旧状态覆盖已停止卡片；恢复后通过。 |
| 三个破坏性操作缺少确认 | 对删定时任务、删风险词、恢复默认设置，打开/取消确认应写入零次，确认写入一次。组合三种动作与取消/确认，校验真实请求数。 | 同文件 `every destructive automation`。三条入口分别恢复旧的直接请求行为，均触发确认前写入断言；恢复后通过。 |

#602（`76a4bdfc`）移除了旧 AnalyticsStage 的宿主注册。旧插件仍用于无界面遥测，以上三条仅在旧视图组件及其遗留套件保留历史回归。新社媒工作台使用自己的 AnalyticsTab、接口与数据状态，相关运行证据来源为 `omnimux-social/src/client/analytics-tab.e2e.test.js`。实际网关登录、第三方同步及桌面视觉验收未执行。

#583（`b439e48f`）移除了旧账号、发布和 PiBrowse 三个插件。原 #532 账号重授权状态核验在 `omnimux-accounts/src/client/ux-overhaul-accounts.test.js`，发布列表误判未登录、保存草稿确认、执行失败恢复在 `omnimux-publish/src/client/ux-overhaul-publish.test.js` / `usePublishFeed.test.js`，PiBrowse 安装可取消与暂存清理在 `omnimux-pibrowse/src/installer.test.js`。各原测试可从 #532 的 Git 树读取，旧 UI 未在当前入口实跑。#532 新引入的选品媒体鉴权、MIME 与路径限制保留 `omnimux-tiktok-selection/src/ux-overhaul-media-route.test.js` 的防御回归，当前变更集中于业务流程。

### 已退役入口与打包端口

| 工单／修复 | 输入域与应始终成立的性质 | 历史对照 |
| --- | --- | --- |
| #556 · `7b10c15b` 账号连接弹窗卡片挤压 | 对 1–3 个支持的平台及 390/768px 视口，实际网格列数应等于平台数，卡片应均分扣除间距后的可用宽度。用同一注册表的 1/2/3 个平台生成，编译真实 React 组件及各自 Git 版本的 CSS，通过隔离 Chrome 读取网格轨道和卡片宽度。 | 旧版 4/6 失败，1–2 平台仍各占三分之一；3 平台两例通过。修复版 6/6 通过。原 `accounts-hub-multi-provider.e2e.test.mjs` 单平台修饰类回归另做 parent/fixed 对照，旧版断言失败，修复版通过。浏览器测量使用普通弹窗外层，宿主原生 Portal 从未进入测试。 |
| #432 / #532 · `9f38fb72` 旧账号重新授权识别 | 对已有待授权账号，普通字段修改或同平台其他账号新增不可宣告目标已连接；仅目标变为 active 时应回执目标 ID。生成这三种真实载荷变化，经 React `useAccounts().watchConnect`，使用受控轮询和 fetch。 | 父提交 1/3 通过，误接收不同账号、漏接收目标恢复。修复提交 3/3 通过。该修复提交原三条账号回归 3/3。将原回归直接移植父提交时，新导出 `findConnectedChange` 不存在并导致导入失败，因此用两版共有的 `watchConnect` 做行为对照。 |
| #432 / #532 · `9f38fb72` 旧发布列表和草稿 | 对列表失败、确认 401、脏草稿离开和并发切换 Tab，界面应分别可重试、提供登录入口、先确认离开、忽略上一 Tab 的回执或闭包，保留成功列表排序。复用原始业务夹具生成三组组合，涵盖中英文接口错误和草稿内容、不同记录 ID、草稿与已发布双向切换及进入全量视图。 | 用同一生成后的 `ux-overhaul-publish.test.js` 对照两版。父提交在五项业务断言各失败三次，共 15/15；修复提交 15/15 通过。覆盖有界的 UI／网络夹具，真实发布或账号授权未执行。 |
| #432 / #532 · `9f38fb72` 旧 PiBrowse 取消安装 | 对任意有效的下载进度，正在下载时界面应提供取消，由按钮发出一次 `cancel_install` 请求。下载已进入解包及 IPC 回退时取消应隐藏。用两版共有的 `PibrowseStage`，生成 25%／50%／75% 的进度值、不同字节数和中英界面。 | 复用 `ux-overhaul-pibrowse.test.js` 的原挂载夹具，父提交 3/3 在实际界面缺取消按钮的断言失败，修复提交 3/3 通过按钮请求和解包／IPC 回退对照。另保留 `installer.test.js` 的真实临时文件清理回归，修复版 1/1；父提交缺少取消方法属于接口缺失，未计入行为对照。第三方 DMG 与真实安装未执行。 |
| #579 / #589 · `4e6d9377` 打包 Host 冒烟脚本固定端口冲突 | 对一个已占用的默认 loopback 端口，冒烟入口应写入临时端口偏好，由系统分配不同的 loopback 端口。为 3 个系统分配端口生成已占用夹具，加载父提交和修复提交的真实脚本，以最小 runtime 替身执行真实 Node socket 绑定，在 listener 阶段终止脚本。 | 父提交 3/3 报 `EADDRINUSE`；修复提交 3/3 绑定新端口。现有 `app/dsh-desktop-next/tests/packaged-payload.spec.ts` 保留静态默认值断言。本次没有运行真实打包 Electron，`verify-fuses.ts` 使用与包同架构的 Electron 和配套真实 native runtime；此对照只验证脚本向启动器传入的偏好与端口冲突。 |


#589 的在用入口已增加正式 `app/dsh-desktop-next/tests/shared/packaged-host-smoke.spec.ts`。Vitest 在当前脚本通过 1 项属性（3 个占用端口）。将完全相同的属性与 `4e6d9377^` 的脚本放入一次性目录时，Vitest 在目标断言失败，记录到 `EADDRINUSE`。同法换回 `4e6d9377` 的脚本则 1 项通过。两次对照的输出见 `property-retired/589-durable-{parent,fixed}.log`，本机源文件未替换。

发布和 PiBrowse 的生成历史对照入口为 `python3 .workbuddy/evidence/property-retired/replay-generated.py`（任务工作树根目录），逐例原始输出见 `532-{publish,pibrowse}-generated-{parent,fixed}-*.log`。生成器只改写一次性目录中的历史测试夹具，应用源文件由对应 Git 提交原样解包。
账号、发布与 PiBrowse 旧插件在 #583 退役。历史对照临时组装父提交和对应修复提交的文件与夹具，保留合入时的工程入口。

# 角色工作台属性及修复前后对照

套件 `plugins/plugins/omnimux-influencer/src/client/stage-contract.test.js`。原有 12 个用例及断言保留。第一轮工作树及独立临时包恢复后 18 项通过。追加 #606 后独立临时包恢复为 19 项通过，0 失败，0 跳过。`inspectTestStandardChange(HEAD, candidate)` 返回 `allowed: true`、`changedCases: []`。

在独立临时目录复制插件源码、数据及新增测试并链接已安装测试依赖。每次仅将下表对应的源逻辑还原为历史行为，运行 `node --test --test-name-pattern='<该属性>' src/client/stage-contract.test.js`，恢复后统一运行 `node --test src/client/stage-contract.test.js`。八次撤回均退出 1、命中的唯一属性有预期业务断言失败。恢复后退出 0。共享工作树没有生产源码改动。

| 工单与修复 | 属性 | 输入生成和历史种子 | 撤回修复后的结果 |
| --- | --- | --- | --- |
| #580/#581 `32647bf6` | 对带提示词的视频历史条目，预览的复制操作须把完整提示词逐字写入剪贴板。 | 三种视频模式与有中文、emoji、换行和空白的短提示词。保留 `Recreate dance clip`。 | 恢复旧 `CopyButton value` 接线，最小反例复制为 `undefined`。测试剪贴板是 JSDOM 的 `execCommand` 捕获。 |
| #580/#581 `32647bf6` | 对从不同模式重新生成的历史视频，界面须激活保存的模式，回填原提示词和受支持时长。 | 生成三组跨模式切换、提示词和 `-1/5/10` 时长。保留运动交换到爆款复刻及自动时长。 | 移除本修复新增的 `onRegenerate` 接线，预览中找不到重新生成操作。 |
| #580/#581 `32647bf6` | 对请求 `-1` 自动时长的合法目录枚举，声明支持时保留 `-1`，否则采用最接近普通默认时长的合法值并记录调整来源。 | `-1` 字符串及数字，随机有限正时长集合，任选是否支持自动。保留 `[-1,5,10]` 和 `[6,10]`。生成候选固定时长都不小于 6，最接近 5 等价于最小值。 | 恢复修复前参数归一函数，`[5,10]` 不支持自动时未生成 `from: -1` 调整记录。 |
| #595 `96bd89ef` | 对可接受的历史草稿换到更严格模型时，每张图保留原顺序和视频引用，仅将不兼容草稿标错并禁止提交，换回后恢复可提交。 | 生成模型上限、0–4 张超额量和视频支持标记。历史 12 张转上限 9 且无视频能力。使用 `resolveEffectiveRoleConfig` 构建模拟目录。 | 移除 #595 新增的超额标记渲染，最小反例为上限 2 及 3 张图，超额图未标错。 |
| #633/#636 `e9f11dca` | 对生成和历史重试遇登录门槛的操作，关闭登录时呈现对应本地化文案，仍在授权时沿用已有弹窗，确认登录后重验一次并只提交一次。 | 中英文 × 两个实际按钮入口 × 取消、授权中或登录成功，共 12 组合。 | 撤回专用文案显示，中文显示英文提示。单独撤回复查后，登录成功只进行了首次预检，未进入提交。 |
| #642/#644 `db088818` | 对无提示词的已存视频任务，历史卡的可读标题和访问名称都应显示本地化种类与任务后缀。 | 生成三种视频模式、语言及六位后缀，保留历史 `爆款复刻 123456`。 | 换回历史 `HistoryPanel`，卡片无障碍名称为内部任务键 `inf_demo123456`。 |
| #603/#606 `5afeeb53` | 对已经打开的参考素材选择器，资产库创建、更新或删除应各拉取一次概览并显示新卡片状态，无关 Hub 事件不触发读取。 | 生成 create/update/delete 及合法 lrev 和资产 ID，保留三条固定新建、重命名和删除夹具。夹具按生产事件携带 lrev、arev、op、ids 和 assetType。 | 仅移除新增的 omnimux:assets:changed 订阅，最小反例 create/lrev=1，实际概览计数停在 1，预期为 2。 |

原有预设复制、面板样式、激活对比和共享托盘断言仍执行。JSDOM 验证展示文本、交互结果及 CSS/结构契约。真实操作系统剪贴板、角色工作台窄卡几何、浏览器渲染颜色、真实 Host 授权和模型调用本轮未复验。此处的目录、认证与额度状态均为离线夹具。

### Hub 媒体、模型与市场

测试表中的目录均相对于仓库。涉及提供方的测试在 Hub 合约入口注入本地响应，文件和浏览器探针使用隔离临时环境。

| 工单／PR · 修复 | 对哪些输入，什么性质应成立 | 生成器、回归入口和历史结果 |
| --- | --- | --- |
| #585 · `5836aca6` 多图字段冲突 | 对目录允许的合法参考图，单图生成单数字段，多图保留顺序且只生成复数字段。 | Hub `gateway-truth-reconciliation.test.js`，Muse、Google、Grok 允许的 1 至上限张数和可区分的序列，固定历史双图、单张和上限。撤回映射后请求多出旧单图字段，恢复通过。原 Seedream、OpenAI 及适配器用例保留。 |
| #598 · `d53f5e14` 画幅投影 | 对 gpt-image-2.6 目录内的文生图和图生图请求，画幅按目录传给 size，分辨率采用规范拼写。 | Hub `gpt-image-2.test.js`，穷举有效画幅、清晰度大小写和操作，保留 3:4、2k 反例及省略清晰度。历史 3:4 误投影为 1024x1792，恢复通过。 |
| #598 · `d53f5e14` 角色工作台 2K 偏好 | 对已注册的角色生图模型，两条出图入口都按原拼写使用可用的 2K 档位。 | Influencer `service-http-tools.test.js`，生成上下写、枚举乱序、缺档或空档，运行角色图和多视角。撤回查找后两入口丢失 2k，恢复通过。 |
| #584 · `c4bb9507` STT 请求缺粒度 | 对支持的 multipart 音频、语言和输出格式，只有 verbose JSON 请求词与段时间戳。 | Hub `stt.test.js`，交叉 MP3 / M4A、三种语言设置、六种格式设置。历史 verbose JSON 缺两项粒度，恢复通过。原输出丢弃不合法时间和细节的用例保留。 |
| #584 · `c4bb9507` 下载误拒 | 对合法媒体头和支持的通用 MIME，任务下载按原字节保存。 | Hub `download-retry.test.mjs`，生成图片／视频／音频签名和两种通用 MIME。撤回下载端字节判定后合法图片被拒，恢复通过。保留原异常类型、空头和错类型回归。测试覆盖传输字节检查，媒体解码另验。 |
| #584 · `c4bb9507` 同步 TTS 误拒 | 对合法缓冲区与支持的通用 MIME，TTS 保存完整字节，非音频拒绝写入。 | Hub `speech.test.js`，组合 AAC、MP3、WAV 与两种通用 MIME。撤回 TTS 调用点字节判定后合法音频被拒，恢复通过。使用本地响应。 |
| #544 / #545 · `fcca855c` 参考音频一律交给传输 | 对可托管的本地和已托管的参考音频，准备引用时只处理音频字段一次，原台词不变。 | Hub `reference-storage/prepare.test.js`，文件名、扩展名、已有托管路径及普通文本；固定旧 WAV 样本。撤回字段处理后返回原本地路径，恢复通过。 |
| #544 / #545 · `fcca855c` 语音漏用启用的引用存储 | 对本地文件或内联音频，启用引用存储且准备失败时，应在任何网关中继前返回错误。 | Hub `media/voice-clone.test.js`，文件和 WAV 内联样本。撤回音频分流后调用了中继夹具，恢复通过。保留原无托管路径拒绝和托管成功用例，真实服务与存储未调用。 |
| #547 / #548 · `017cab75` 退役工具仍被推荐 | 对附带的任意合法视频引用，导引应去重并按输入顺序保留其原样，推荐当前 video_analyze 的 video 参数。 | Hub `workbench/reference-navigation.test.js`，生成合法 ID、顺序和重复，保留旧附带素材文本。撤回替换后推荐旧工具，恢复通过。 |
| #633 / #636 · `e9f11dca` 配额及登录 HTTP 映射 | 对角色图、多视角、视频及重试入口，登录和配额错误应返回对应 HTTP 状态和语义码。 | Influencer `service-http-tools.test.js`，生成两个状态 × 中文或通用消息 × 四条入口。撤回状态映射后登录错误变成 500，恢复通过。 |
| #603 / #606 · `5afeeb53` 预览引用未解析本地资产 | 对合法库内预览引用，显式文件 ID 应解析对应文件，省略应使用封面。 | Influencer `service-http-tools.test.js`，生成资产 ID、1–4 个文件、指定末文件或封面，模拟真实文件和图片服务。撤回解析后错误进入远端 DNS 夹具，恢复通过。 |
| #595 · `96bd89ef` 素材被静默截断 | 对所选模型，槽位上限以内的有序素材应全部提交，超限在调用提供方前应显式失败。 | Influencer `service-http-tools.test.js`，生成 2、4、6 等上限的精确边界和多一张，实际读本地文件。恢复旧截断后多一张仍提交，恢复修复通过。 |
| #588 · `1741fc16` 选中卡悬停丢样式 | 对舞台和弹窗的已选卡，亮暗主题下悬停和按下都应保留选中颜色。 | Influencer `button-state-contrast.e2e.test.js`，生成两种作用域、主题、宽度、两个状态，Chromium 测真实产品和共享按钮 CSS 的计算值。等优先级的属性选择器控制状态，未实测鼠标设备。撤回选中态覆盖后颜色取自共享 hover Token，恢复通过。 |
| #503 / #533 · `6c05664b` 市场显示不属于当前 Profile 的卡片 | 对安装集合、依赖和 bundle 子集，市场只显示当前 Profile 允许显示的条目，并且仅从安装包读取版本。 | Market `builtin-plugins.test.ts` 的临时双 Profile 夹具覆盖服务端。`plugins-column.e2e.test.js` 在 Chromium 生成空／一张／多张实际快照。换回历史组件后实际卡片与 supplied snapshot 不符，恢复通过。原异常状态、重试、亮暗及宽窄入口保留。 |
| #487 / #504 · `c5b2c3eb` 市场卡片拥挤 | 对典型桌面和分屏容器宽度，置顶卡保持一行，窄宽度下轨道可滚动且页面不横向溢出。 | Market `plaza-contrast-grid.e2e.test.js`，七种宽度和五张卡。撤回布局 hunk 后历史 1388px 的卡片最高 171px，超过 160px 断言，恢复通过。 |
| #487 / #504 · `c5b2c3eb` 市场搜索对比度 | 对亮暗主题，搜索提示及卡片标签均可读，生成的宽度变化保留几何兼容性。 | 同上，断言计算后的色值与对比度。单独撤回搜索提示样式后低于 4.5:1，恢复通过。 |
| #592 / #631 · `b1e266a2` 默认模型晚于场景绑定 | 对支持的文本服务、新增或替换的 BYOK 绑定，写入场景前路由和代理默认模型必须就绪。 | Hub `byok/http.test.js` 生成两个提供方 × 有无原绑定，纯内存设置和凭据。历史版先进入场景绑定写入，提交顺序断言失败，恢复通过。 |

### 固定版防御回归

为 #618、#621、#628、#634、#654 保留已修复的原防御性用例。离线结果用于检查现行访问控制、媒体类型、资源上限和更新说明契约。历史撤回结果仅登记为未执行。

## 旧标准变更

以下既有用例延续原行为断言，并纳入原历史输入及新增输入组合。名称变更用于标注历史工单，断言移入循环或辅助函数以供每组生成输入复用。

- `plugins/plugins/omnimux-influencer/src/service-http-tools.test.js` :: `maps needs-omnimux to HTTP 401 and quota-exceeded to HTTP 402 across errors and HTTP dispatch`
  保留角色生成和重试的状态码及错误码检查，扩展到全部三种生成入口和两种错误。
- `plugins/plugins/omnimux-market/src/client/plaza-contrast-grid.e2e.test.js` :: `Chromium E2E：亮/暗双主题 WCAG 对比度 >= 4.5:1、标题字阶有序、1440/1280 五列无截断且 <1060px 置顶单行横滚零孤卡`
  三种原宽度保留，置顶数量、字号、对比度和窄屏滚动断言继续执行，另测四种宽度。
- `plugins/plugins/omnimux-market/src/client/plugins-column.e2e.test.js` :: `Chromium E2E：PluginsColumnTab 真实渲染在亮/暗双主题、宽/窄视口、四档徽标、骨架与错误重试态均合规`
  原断言全部保留，新增实际渲染卡片与多个 Profile 快照逐项相等的断言。
- `plugins/plugins/omnimux-social/src/engine/login-chain-fixes.test.js` :: `reconnects CDP session when cross-origin navigation invalidates session (-32001) and completes auto-import`
  原跨域失效样本继续跑，复用重连和完整导入的断言并生成不同会话序列。
- `plugins/plugins/omnimux-social/src/engine/pibrowse-fixes.test.js` :: `uses page.read IPC instead of pages.list, defaults cdp=true, reuses running profiles, and resolves DevToolsActivePort`
  已启动 Profile、端口发现、页面读取和默认 CDP 行为继续执行，新增合法 ID、端口及前后台组合。
- `plugins/plugins/omnimux-social/src/engine/sidecar-recovery.test.js` :: `terminates stalled login-flow polling cleanly when sidecar goes offline or user closes login browser window`
  两个原关闭原因及回收断言复用到生成输入。独立保留原 socket 恢复行为检查。
- `plugins/plugins/omnimux-tiktok-selection/src/client/ux-overhaul-tiktok-selection.test.js` :: `LibraryAssetsPanel and ThreeGatePanel drop stale out-of-order responses and stopped-task poll overwrites`
  原乱序查询和 G2 停止回执包含在生成组合，查询和停止用例分别验证。
- `plugins/plugins/omnimux/src/byok/http.test.js` :: `PUT syncs byok-* text route and saves agentDefaultModel BEFORE persisting scenarioBindings`
  保留 OpenAI 历史模型和顺序断言，并验证两种服务和既有绑定状态。
- `plugins/plugins/omnimux/src/catalog/contract/submit-guard/gpt-image-2.test.js` :: `gpt-image-2.6 gateway model maps aspect ratio verbatim to vendor.size and normalizes resolution without DALL-E pixels`
  保留原两种操作和断言，在相同目录夹具穷举画幅、合法分辨率和大小写。
- `plugins/plugins/omnimux/src/media/download-retry.test.mjs` :: `downloadMediaFile: application/octet-stream 通过真实魔数嗅探按能力放行，伪造字节与非二进制头仍 fail-closed 拦截`
  保留原媒体和拒绝样本及字节检查，合法媒体均执行两种通用 MIME。
- `plugins/plugins/omnimux/src/media/speech.test.js` :: `generateSpeech sniffs valid audio magic bytes and rejects non-audio under application/octet-stream`
  AAC、MP3 和错误页原夹具保留，增加 WAV 及另一通用 MIME。
- `plugins/plugins/omnimux/src/media/stt.test.js` :: `STT sends word and segment timestamp_granularities only for verbose_json`
  原五种格式按相同字段值断言，新增默认格式、语言及两种音频容器组合。
- `plugins/plugins/omnimux/src/media/voice-clone.test.js` :: `voice_clone routes prompt_simple through referenceStorage when enabled without falling back to gateway relay`
  保留本地 WAV 路径和原失败诊断及零中继断言，内联 WAV 执行相同检查。
- `plugins/scripts/sync-repeat-install.test.mjs` :: `sync rewrites semver dsh-ui-kit dependencies to managed snapshot and resolves subpath exports offline`
  原版本及实际离线子路径导入继续验证，复用同一断言检查更多合法范围。
- `plugins/scripts/sync-retired-prune.test.mjs` :: `prunes omnimux-pibrowse, omnimux-accounts, and omnimux-publish while preserving omnimux-social`
  原三个包及在用包的清理和保留断言继续执行，新增 scoped 以及重复 bundle 的输入。
- `plugins/scripts/test-env-bootstrap.test.mjs` :: `live Dev overlay resolves monorepo plugins/plugins/* without dangling symlinks and materializes missing plugins like omnimux-viewer`
  原双层插件布局、四包、链接和 Viewer 物化断言保留，辅助夹具还生成平铺和新增/已装组合。
