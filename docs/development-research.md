# 需求确认后的研究与决策

协调 Agent 从已确认的用户任务出发，先查案例、数据和真实性，再选方案。研究、演示和评审都可以委派，协调 Agent 对最终选择和验收负责。

## 触发分级与入口

- **编码前先分级**：动手写产品代码前按 [触发矩阵与调研模板](decision-research-template.md) 判定任务属于 `L1`（跳过）、`L2-Light` 还是 `L2-Heavy`，避免写完代码后事后补编调研。
- **种子库优先**：先查 [领域对标索引](benchmarks.yaml) 中的已核实标杆；对于 `L2-Heavy` 重大决策，即使命中索引，也须按矩阵补齐 2 至 3 个不同实现路线的开源项目及至少一处反面样本（Issue、RFC 或架构迁移记录），无匹配时直接检索近 12 个月活跃维护的开源实现。
- **只读隔离执行**：外部源码翻阅优先在只读研究子代理或独立调研阶段完成，主会话只消费结构化结论，避免大段第三方代码污染实现上下文。

## 按要解决的问题选参考

| 要决定什么 | 主参考与已查到的案例 | 转成 OmniMux 的验收问题 |
|---|---|---|
| 电商创作入口、素材顺序、首次使用 | CreatOK 首页在同一输入区切换创作模式；复刻页先收参考视频和商品图，更多设置收起次要信息。[首页](https://www.creatok.ai/zh) · [复刻页](https://www.creatok.ai/viral-video-cloning) | 首次进入能否看懂要交什么素材、在哪里开始、会得到什么？切换模式后还能否看清当前输入？ |
| 专业创作界面、视觉层级、预设和参数 | Higgsfield 的视频页把素材、模型和生成动作放在创作面板，旁边展示可筛选的视觉预设；工作室指南介绍预设与精调的关系。[视频页](https://higgsfield.ai/zh/ai/video?model=genjutsu) · [工作室指南](https://higgsfield.ai/blog/cinema-studio-4-0-complete-guide) | 用户能否从看中的示例直接开始？默认状态能否完成常用任务，需要时能否找到精调入口？ |
| 画布空间操作、节点关系与多选 | 优先观察本地 MiniMax Design 的随包示例。4.0.16 的示例含两个有坐标和素材引用的预览节点及一条有方向的来源连线；安装包也包含平移、选择、缩放和组合操作。[官方画布介绍](https://design.minimax.io/en) | 对本次涉及的操作，用同一组节点连续操作。缩放后能否准确选择？组合再解组时，素材、位置和已有连线是否符合预期？ |
| 代码风格、模块职责、错误处理 | BeefTV 把页面、请求及错误处理分开，要求新增抽象能消除重复或隔离协议。采用这些约束时，优先复用 OmniMux 相邻模块的命名、组件和接口。[本地检出对应的工程规则](https://github.com/glanderness/BeefTV/blob/e13263c948fbbada3724442fc2c9ee6aaea6cfa2/AGENTS.md) | 是否复用了正确的业务入口？服务出错时，调用方能否知道哪里失败？ |
| 测试层次、自动检查与工程规则 | BeefTV 的请求测试覆盖成功、业务失败、额度不足和取消；较新版本将结构检查纳入 CI。核对所参考的提交、实际测试及运行记录，再选择本仓适用的检查。[请求行为测试](https://github.com/glanderness/BeefTV/blob/ff18f0d0afaa225ea13b25c4f04880f7b7124cdd/web/test/api-request.test.ts) · [质量检查实录](https://github.com/glanderness/BeefTV/actions/runs/44445371359) | 当请求送达但业务失败、被取消或重试时，用户看到的结果和保存的状态是否一致？哪些能由单测验证，哪些必须进入产品实测？ |
| Agent 分工、自动检查、证据交接 | Magpie 让评审追溯受影响的子系统和过往失败。其预览流程对具体提交规划点击、输入、悬停，按版本保存截图或录像；公开 PR 有从旧版复现到候选版复验的记录。[子系统评审](https://github.com/yetone/magpie/blob/62378c5f8473539f358993d30fc24b60b4904212/docs/subsystems/README.md) · [预览流程](https://github.com/yetone/magpie/blob/62378c5f8473539f358993d30fc24b60b4904212/.github/ui-preview/README.md) · [实际案例](https://github.com/yetone/magpie/pull/1045#issuecomment-6022464962) | 接手的 Agent 能否独立找到实测版本、复走关键步骤、识别未验项，并从失败处继续？ |
| iOS 设备自动化控制、感知与低延迟执行 | Stardive 通过 1x JPEG 与编号可见元素树（`ElementList`）压缩感知输入，用 `ScreenTrust` 三态控制单次观察多步批处理，将连续点击合批为单次触控 RPC（`tap_points`），并用 `ElementListSettling.settledLook` 复用稳态观察帧。[AgentLoop](https://github.com/DanielOu1208/stardive/blob/815b8255fb0d6743f9f96d72a867d6915a1f0058/Core/AgentLoop/Sources/AgentLoop/AgentLoop.swift) / [ScreenTrust](https://github.com/DanielOu1208/stardive/blob/815b8255fb0d6743f9f96d72a867d6915a1f0058/Core/AgentLoop/Sources/AgentLoop/ScreenTrust.swift) / [ElementList](https://github.com/DanielOu1208/stardive/blob/815b8255fb0d6743f9f96d72a867d6915a1f0058/Core/RunnerClient/Sources/RunnerClient/ElementList.swift) / [iCTRL 补丁说明](https://github.com/DanielOu1208/stardive/blob/815b8255fb0d6743f9f96d72a867d6915a1f0058/vendor/VENDORED.md) | 同一屏幕观察能否在安全边界内合批连续操作并复用稳态帧？提速方案是否保留现有 WDA 能力、社媒拟人节奏与 `agent_usable` 权限防线？ |
| 社媒运营插件工程实践、防风控自动化与排期告警 | Moltskin-Browser 作为 `omnimux-social` 重点关注的优先工程参考标杆，覆盖无 `Runtime.enable` 的 CDP 拟人交互、多格式代理解析、社媒定时错峰日历、终态截屏留证、Webhook 告警与多平台发布器分层。[架构说明](https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/docs/ARCHITECTURE.md) / [拟人交互](https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/humanize.py) / [代理解析](https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/proxy_parser.py) / [发布日历](https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/social_ops/calendar.py) / [社媒发布器](https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/social_publishers.py) / [通知与 Webhook](https://github.com/yushui2022/Moltskin-Browser/blob/98842a74ec2faca34d5ad3ea0d0c157c02f491d8/moltskin/services/core/webhooks.py) | 拟人交互是否零 `Runtime.enable` 且可切换？代理、定时、留证与告警是否满足脱敏、并发安全与 SSRF 边界，并守住 `agent_usable` 仅限 UI 修改红线？ |
| Bots 侧边栏、置顶分组、拖拽排序与高频桌面交互 | Orca（固定提交 `67a3bee8d8ed`）的置顶折叠区、两行分组卡片、菜单与快捷键顺序、独立置顶排序及同容器拖拽边界。[侧边栏源码](https://github.com/stablyai/orca/tree/67a3bee8d8ed01ce724480f8801286e66831a921/src/renderer/src/components/bots/sidebar) / [分组与置顶源码](https://github.com/stablyai/orca/tree/67a3bee8d8ed01ce724480f8801286e66831a921/src/renderer/src/components/bots/folders) | 冲突 UI 与交互是否优先对齐 Orca 而未折中缝合？视觉与交互是否同轮核对，且守住本仓 Token 与真实后端能力边界？ |
| 视频剪辑器（`omnimux-clip`）的 Agent 工具契约、无窗预览、草稿事务与时间轴交互 | 以原生上游 OpenReel Video（最新主干无可见窗 MCP 桥、能力自省与错误修复指引）、OpenMotion（完整命令 Schema、强幂等与无头导出核验）与 Editroom（引擎直出草稿帧、显式轨道层级语义、精确时间点看片与友好边界报错）三者并列作为优先参考标杆。[OpenReel MCP 核心](https://github.com/Augani/openreel-video/blob/ed150e8900a6b75713d4fd57418ea132e1a0a888/apps/desktop/src/main/mcp/core.ts) / [OpenReel 无头宿主](https://github.com/Augani/openreel-video/blob/ed150e8900a6b75713d4fd57418ea132e1a0a888/packages/agent/src/headless-host.ts) / [OpenMotion 编辑 Schema](https://github.com/nexu-io/openmotion/blob/7390abc9237e80bf1846d5975f00a532c5c5466c/packages/edit-core/schema.ts) / [OpenMotion 导出核验](https://github.com/nexu-io/openmotion/blob/7390abc9237e80bf1846d5975f00a532c5c5466c/scripts/verify-export.ts) / [Editroom MCP 工具](https://github.com/robbietilton/Editroom/blob/34eefa77b8a76a6d012d4a7f98cae8efae62f0bd/Editroom/MCP/MCPTools.swift) / [Editroom 影子草稿](https://github.com/robbietilton/Editroom/blob/34eefa77b8a76a6d012d4a7f98cae8efae62f0bd/Editroom/Magic/MCPDraft.swift) | 无可见窗口或跨会话后台运行时能否不抢焦点完成编辑与抽帧核验？工具 Schema、轨道层级/坐标语义与越界报错能否避免 Agent 盲猜试错？ |
| 是否解决本产品的问题、是否值得改 | OmniMux 自身的用户任务、可复现的工单、当前运行版本和已获授权的使用数据。界面实现遵循本仓[共享组件与样式](../plugins/packages/dsh-ui-kit/README.md)。 | 同一入口、输入和环境下，改前哪里受阻，改后能否完成？哪些改善有实际测量？ |

前端任务结合 CreatOK 的任务路径和 Higgsfield 的视觉层级；涉及画布时，以本地 MiniMax Design 作为空间交互的首要对照。工程和自动化问题分别查 BeefTV 和 Magpie；涉及 iOS 设备控制、屏幕感知或移动端低延迟自动化时优先对照 Stardive；开发或演进社媒运营插件（omnimux-social）时优先对照 Moltskin-Browser 的工程实践；涉及 Bots 侧边栏、置顶分组与桌面高频工作区交互时优先对照 Orca（`stablyai/orca`），用户要求 1:1 对齐指定标杆且与本仓旧 UI 或旧交互冲突时，以标杆为准整套替换，不做折中缝合，同时保留 `--dsw-*` Token、`dsh-ui-kit` 与真实后端能力边界；开发或演进视频剪辑插件（omnimux-clip）及其 Agent 工具链时，优先对照原生上游 OpenReel Video、OpenMotion 与 Editroom 的工程实践。仅文档、已知故障等小改动，可用相关条款、历史实例和本仓复现完成研究。按任务取证，无需每次遍历全部项目。

## 定方案前留下什么

在已有任务规格或工单记录研究依据，`L2-Light` 与 `L2-Heavy` 任务须在 `specs/<task>.spec.md` 中按 [调研模板](decision-research-template.md) 填写 `## 开源对标与方案决策`（或符合条件的 `## 免调研声明`）；插件任务同时须按质量闭环门禁保留顶层 `## 假设` 与 `## 证伪方式` 两节（各不少于 20 个非空白字符，不得以三级标题 `### 证伪条件与最小验证` 替代）。无需规格的 `L1` 或轻量任务可先记在任务对话，再在 PR 说明中摘要。进入公开仓的规格、工单和 PR 均只写可公开的事实与来源，原始内部数据留在获准的位置。

1. **案例与来源。** 写明用户要完成的动作、当前受阻点，以及参考案例里与这个决定有关的具体行为。附可重找的页面、版本或提交及文件位置。来源暂不可用时，改查官方文档、公开源码或本仓可复现案例，注明证据能支持到哪一步。
2. **数据与真实性。** 记录观察条件、样本和结果。能量化时记录有意义的基线，例如同一任务的操作步数、错误出现次数或完成耗时；交代样本量、环境和测量口径。分清亲手操作、源码或示例所示、厂商自述及待验证推断。没有可信数据就写未知和验证方法。一次演示不能推出成功率、转化率或节省时间。
3. **取舍与验证。** 写出采用什么、为何适合本仓、哪项证据会推翻它，以及对应的用户动作和通过条件。有实际备选时说明放弃理由。协调 Agent 核查足以改变选择的依据；有分歧时先做最小可逆试验。研究结论不得自行扩大功能范围或降低已确认的成功标准。

例如，为“整理素材后仍能追溯来源”选方案时，可用 MiniMax 示例的两个节点和一条连线构造对照。先在 OmniMux 记录现状，按任务范围执行整理动作，再核对素材、位置与连接。示例提供了测试输入；要声称新版更快，还须在可比条件下测量改前和改后。

## 从演示验到合入版本

- **演示评审。** UI 改动先做可打开的高保真前后对照。Agent 操作同一任务，查看主操作和素材是否有清楚的视觉顺序、布局是否对齐、键盘焦点是否可见，以及窄屏、亮暗主题、打开的浮层和相关的等待或失败状态。发现问题就修改演示，满足已确认需求后自行实施。
- **运行验收。** 在候选版本的真实入口复走同一任务，比较演示和实物。静态画面用同场景截图核对；拖拽、切换、连续编辑等用操作序列与前后状态，必要时附短录像。快速交互按用户的操作节奏执行，按验收项记录即时反馈或界面稳定后的可见结果。涉及布局时，记录尺寸或位置，必要时实点关键控件确认命中。留存实测版本、输入和实际结果，区分夹具、真实运行和真实业务调用。内部证据保存在获准的位置，公开 PR 只放可公开的摘要和引用。
- **合并与交付。** PR 中可追溯到研究决定和验证结果。协调 Agent 核查后按[合并与复核](../AGENTS.md#合并与复核)交付，修复失败并复测。对外发布、生产写入或其他超出任务的授权继续单独处理。

### 画布分组试跑

首次交付验证了组内节点和连线的显隐、节点位置及存档。合入后复看截图发现，快速收起、解体再撤销时，节点和连线都正确隐藏，实际画出的组框却还可能使用展开时的尺寸。原来的结果记录缺少组框尺寸，已有检查可以全绿。修复后用同一组节点连续操作，把可见组框和实际命中外框都测了一遍。两者收起后为 220 × 44，重新展开恢复原尺寸。候选与合入版本都按同一条件复测。 [首次交付](https://github.com/omnimux-ai/omnimux-client/pull/112) · [复核修复](https://github.com/omnimux-ai/omnimux-client/pull/116)

收尾时，工作树已切到合入提交进行验证，移除目录后两个压缩合并的本地任务分支仍在。下次从建分支开始记录所属任务，复核结束按记录逐个确认对应的 PR 和合入提交，再分别核对工作树和分支的清理结果。工作树已移除时，也要检查该任务留下的本地分支。
