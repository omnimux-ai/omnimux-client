# #841 工作流依赖与清单

工单 [#841](https://github.com/omnimux-ai/omnimux-client/issues/841) 限定工作流和配套静态检查。保持桌面壳、可见界面、项目数据格式与发布流程不变。

## 依据和验收

- 基线 ba7b686c。按 [#415](https://github.com/omnimux-ai/omnimux-client/pull/415) 的工具边界，最后一个允许传递工具定义查找闭包的文件是工作流 Host。两处注入分别连接 HTTP 与执行管理器。核对 Hub 的 `src/official/mount.js`、`social-data.js` 和视频插件 `src/index.js`，社媒服务使用 `socialData.fetch(args)` 返回含 data 的结果，本地处理使用 `videoProcess.execute(task)`。两条入口都应延迟查找服务，禁用能力时拒绝执行，保留 [#834](https://github.com/omnimux-ai/omnimux-client/pull/834) 已验证的临时不可用降级和轮播解析。
- 检查 Host、React 18 客户端、共享层指向 `src/canvas/` 的相对导入。新迁移的纯模块无需 React，客户端和画布分别使用自己的 React 运行时。线路约束仍在各入口注册，分组检查追踪同一实现。核验项目入口和画布加载。
- 从工具注册、接缝查询、项目与执行目录以及活跃客户端注册核对清单。基线注册 13 项，清单 11 项，文档声称 12 项。撤销遗留豁免，检查表格读写、导演台、版本、注册表、存储和入口一致性，保留语言订阅绑定回归。

## 回归验证

### 社媒和本地媒体执行

- 输入范围：TikTok、Instagram、X 的有效帖子链接，正常、禁用、鉴权或额度拒绝以及临时不可用的社媒服务，存在或缺失的视频处理服务。
- 性质：调用对应服务方法且正确传递平台、操作和原链接。显式拒绝不发起备用请求，缺少本地服务不查找工具定义。HTTP 和无头执行均可取回有效媒体。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/routes/videoExtractionRoutes.test.mjs`
- 撤回后失败：在 ba7b686c 的隔离构建运行下方同组用例，平台请求未进入服务，禁用时仍尝试备用请求，无头输出状态为 error。单独保留第一次迁移并撤回状态码判断时，普通 HTTP 403 同样触发了第二次请求。
- 恢复后通过：同组 58 项通过，三个平台的调用和落盘字节一致，四种具名拒绝及普通 HTTP 401、402、403 均无后续请求，无头输出 completed。

### 直链和帖子识别

- 输入范围：路径扩展名为 mp4、MOV、webm 或 m4v 且查询参数包含帖子地址的媒体直链，以及仅在查询参数中包含视频扩展名的 TikTok 帖子。
- 性质：媒体直链只下载原始地址，不调用社媒服务或标记平台。帖子仍走能力检查，被拒绝时不下载。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/routes/videoExtractionRoutes.test.mjs`
- 撤回后失败：在 42cb9e61 上验证，关闭社媒能力后带来源的媒体直链返回 403，未能下载。
- 恢复后通过：四类直链均按原始地址单次下载，保留查询参数和文件内容。帖子被拒绝后未下载。

### 区分用户拒绝与渠道故障

- 输入范围：Hub 同为 HTTP 402 的用户额度错误与可重试渠道错误，以及 Hub 通用错误未携带状态或携带 400 至 599 的每种状态。
- 性质：用户拒绝和无法排除业务拒绝的通用错误均不向备用服务转发。明确可重试的渠道故障保留 TikTok 备用解析。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/routes/videoExtractionRoutes.test.mjs`
- 撤回后失败：在 36dcad43 上运行两个新增用例，渠道不可用时返回 402，没有恢复素材。通用 502 触发一次备用请求。仅修复 502 后，在 3a3ab08b 上用真实 Hub 解析器复现业务拒绝带 400、451 和 503 均继续下载。
- 恢复后通过：同组用例中渠道故障经备用解析取得视频，201 种通用错误均未发起备用请求。另将 Hub 的 fetchSocialData 与工作流服务串联，替换网络传输，验证 15 种输入。无明确可重试分类的通用 5xx 与业务拒绝经 Hub 处理后无法区分，二者均停止解析。未向第三方发请求。

### TikTok 分享短链

- 输入范围：vt、vm 和 /t/ 分享短链，本地无作品 ID、禁用能力和带状态的请求拒绝。
- 性质：先校验社媒能力。仅在短链缺少作品 ID 且 Hub 抛出无状态码的本地参数错误时，保留该类短链的备用解析。权限拒绝时不转发。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/routes/videoExtractionRoutes.test.mjs`
- 撤回后失败：在 6db2e223 上三种短链经真实 Hub 解析器均得到本地参数错误，未作备用解析。首个路由断言返回 502，期望 200。
- 恢复后通过：三种短链均以原地址作备用解析并取得视频，三种拒绝均无后续请求。

### 返回数据中的业务拒绝

- 输入范围：Hub 已解包的 data 和消息正文中的失败状态、非空错误、拒绝码，以及同时携带媒体地址的嵌套失败响应。
- 性质：在工作流读取的各层中检查失败标记。拒绝时既不发起备用解析也不下载残留素材，正常的状态对象、空错误对象与成功码仍能通过。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/routes/videoExtractionRoutes.test.mjs`
- 撤回后失败：63d09aea 中路由收到拒绝结果后仍请求备用解析。将三种模拟响应传入 Hub 的真实解析器，分别观察到 2、1、2 次后续请求。
- 恢复后通过：三种响应均无后续请求。固定路由用例覆盖九类失败标记和四种包装，成功对照只请求一次有效媒体。另在允许调用备用服务后，若备用结果自身拒绝，网络请求从两次降为一次，不下载残留素材。

### 备用解析的触发条件

- 输入范围：普通文本、JSON 标量、空内容、没有媒体的正常响应、未分类异常、取消和明确的连接重置。
- 性质：不能仅因没有素材就转发原帖。只有真实 TikTok 域名的分享短链本地缺少作品 ID、渠道错误明确可重试或 Node fetch 的底层原因命中可重试连接错误时才尝试备用解析。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/routes/videoExtractionRoutes.test.mjs`
- 撤回后失败：1976ee06 的路由在空响应时请求备用服务。离线 Hub 串联中，纯文本拒绝、JSON 字符串拒绝、空值、空对象和未分类异常均有后续请求。
- 恢复后通过：上述五种输入均无后续请求。原轮播用例以 Node fetch 的连接重置错误模拟临时不可用，保留六张图片、背景音频和封面断言。分享短链和可重试渠道故障的对照仍能提取媒体。

### 帖子链接校验

- 输入范围：Hub 不支持的抖音视频链接、缺少作品 ID 的 X 与 TikTok 个人页。
- 性质：本地校验失败且不属于可解析的 TikTok 分享短链时，保留检查链接的提示，不发起备用请求。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/routes/videoExtractionRoutes.test.mjs`
- 撤回后失败：9175b3ff 的路由断言实际返回 502，期望 422。离线串联 Hub 解析器时，三种输入都返回 extract-failed。
- 恢复后通过：三种输入均返回 422 no-video-found，并且无后续请求。

### 社媒服务缺失

- 输入范围：服务未挂载或未提供 fetch 方法，输入为 TikTok 短链、图文帖、Instagram、X 帖子及独立 MP4 直链。
- 性质：无法校验能力时不向备用服务转发帖子，直接下载媒体不依赖社媒解析。已校验并报告可重试的渠道故障时保留轮播降级。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/routes/videoExtractionRoutes.test.mjs`
- 撤回后失败：e9badced 缺少服务时，短链触发一次备用请求，预期零次。
- 恢复后通过：缺失和方法不完整时，四类帖子均返回 503 needs-provider，无外发请求。直链下载成功。轮播端到端用例明确注入可重试渠道故障，仍验证六张图片、独立音轨、预览和画布存储。

### 分镜抽帧

- 输入范围：视频处理服务未注册或调用失败，分镜分析仍可返回两个镜头。
- 性质：分镜服务不自行启动本地进程。抽帧不可用时保留文字，画面单元格为空。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/routes/videoStoryboardRoutes.test.mjs`
- 撤回后失败：基线构建的分镜服务直接依赖 child_process。另用进程调用计数替身验证，缺少服务时两帧共尝试 8 次本机命令。
- 恢复后通过：分镜服务的构建输入没有进程模块依赖，两类输入都保留两个文字镜头且画面为空。进程计数替身仅用于定位，保留的回归检查构建依赖和分镜表内容。

### 反向依赖

- 输入范围：递归枚举 Host、客户端和共享层的生产源码，覆盖导入、重导出、类型引用、动态导入及 require 中的相对路径字面量。
- 性质：源文件不得依赖画布岛内部模块，纯逻辑经共享层复用。
- 属性用例：`plugins/plugins/omnimux-workflow/tests/canvas-island-boundary.test.mjs`
- 撤回后失败：在 ba7b686c 运行同组用例，解析出 19 个指向画布目录的引用，预期空集合。
- 恢复后通过：同组用例的反向引用集合为空。运行时拼接路径不在静态证明范围内。
- 构建复核：按 Host 的 esbuild 参数分别构建本次涉及的 17 个共享模块，检查 metafile 的输出来源，均未捆绑 React、ReactDOM 或 `@xyflow/react`。完整 Host 仍通过既有的[连线校验](../plugins/plugins/omnimux-workflow/src/shared/graph/canvasConnectionStructure.ts)引入 `@xyflow/react` 的 `getOutgoers` 及其运行时依赖。该路径在基线已有，本次未调整连线算法。

### 工具清单

- 输入范围：完整 Host 实例注册的所有工具。
- 性质：工具名集合与实际注册一致。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/agent-tools.test.mjs`
- 撤回后失败：在 ba7b686c 构建挂载入口，清单比注册结果少两个表格工具。
- 恢复后通过：同组用例验证 13 个工具均与清单一致。

### 工具自验

- 输入范围：构建后 Host 的完整注册清单，三类工具调用以及默认的 200 节点图。
- 性质：自验按清单逐项比对注册名和唯一性，离线环境提供本地连接检查及可用的模拟模型目录和产物。
- 属性用例：`plugins/plugins/omnimux-workflow/src/workflow/agent-tools.test.mjs`
- 撤回后失败：e9badced 执行 `npm run verify:m5`，注册 13 项却要求 3 项。缺失连接检查的自验脚本无法创建工作区，原性能脚本的空模型目录也无法启动执行。
- 恢复后通过：M5 和同样使用连接检查的 M3 自验均通过 13 项。M3 仅重挂载工作流 Host，模拟上游在此期间保留任务。性能脚本保留 200 节点完成断言。

### 退役入口

- 输入范围：客户端延迟注入侧栏之前与之后的全部页签和侧栏协调器收到的导航行。
- 性质：页签 ID 与实际注册一致，客户端不依赖退役浮层。
- 属性用例：`plugins/plugins/omnimux-workflow/src/client/better-sidebar-inject.test.mjs`
- 撤回后失败：在 ba7b686c 运行同组用例，清单中三个页签全部缺席且仍声明 slots 依赖。
- 恢复后通过：侧栏导航行和三个页签均与清单一致，挂载无需 slots。语言订阅的接收者检查已迁至 CanvasTab。

## 复现命令

在工作流插件目录构建 Host 后运行以下命令。基线使用同一组候选测试。合计 62 项，基线 44 通过、18 失败，候选 62 通过，均无跳过。

```sh
node scripts/build-host.mjs
node --import ./test-setup.mjs --test src/workflow/routes/videoExtractionRoutes.test.mjs tests/minimal-app-publish.test.mjs src/workflow/agent-tools.test.mjs src/client/better-sidebar-inject.test.mjs tests/canvas-island-boundary.test.mjs src/workflow/routes/videoStoryboardRoutes.test.mjs
```

## 旧标准变更

- `plugins/plugins/omnimux-workflow/src/client/workflow-stage-locale-bind.test.mjs` :: `WorkflowStage 源码不得把 locale.subscribe 裸传给 useSyncExternalStore`
- `plugins/plugins/omnimux-workflow/src/workflow/routes/carouselExtractionRoutes.test.mjs` :: `carouselExtraction: TikTok 图文轮播通过 omnimux_social_data 分别提取多张图片与独立音频，屏蔽假视频字段`
- `plugins/plugins/omnimux-workflow/src/workflow/routes/videoExtractionRoutes.test.mjs` :: `videoExtraction: 成功调用中枢 omnimux_social_data 提取视频并落盘为本地素材`

旧浮层组件退役后，语言订阅检查改为读取活跃的 CanvasTab。保留丢失接收者的复现和正确绑定断言。两个媒体用例原先向工具定义发送请求，改为验证真实服务的方法名 socialData.fetch，保留平台、视频落盘、轮播顺序与音频断言。另验证明确拒绝时无后续请求。
