# 资产和产品导入的输入校验

## 假设

在 Host 读取本地文件、发起网络请求或发布媒体之前验证输入，可以拒绝越权来源并保留正常的用户选择、文件夹入库、生成物提升、网页导入和错误诊断。检查基线为 `7ad5ca551`。已有检查见 [插件安全边界](../plugins/docs/contracts/plugin-security-boundaries.md)。

## 证伪方式

通过注册后的资产路由和商品导入入口，在独立临时目录与可控响应流上同时检查返回状态、文件内容、事件、请求次数、取消信号与日志。任何未授权内容落盘、错误文本出现在日志里或正常导入失败均推翻假设。

## 开源对标与方案决策

- 决策级别：L2-Heavy
- 决策类型：security
- 决策边界：只处理资产与产品导入。未授权路径、重定向目录和异常端口在副作用前拒绝，网页响应有字节上限，保留位图导入、重复提升幂等和可识别的网络错误分类。

### 对标 1：Node.js

- 来源：nodejs/node
- 固定版本：v22.14.0
- 证据引用：[FileHandle.stat 和文件打开常量](https://nodejs.org/download/release/v22.14.0/docs/api/fs.html#file-open-constants)
- 证据等级：official-doc
- 许可证核验：[MIT 及随附组件许可](https://github.com/nodejs/node/blob/v22.14.0/LICENSE)，仅核对 API 行为。
- 借鉴点：核对目录各路径段和已打开文件的身份，并从同一描述符读取。
- 不采用及原因：只给末级文件传 O_NOFOLLOW 无法证明上级路径未改向。
- 反面样本或已知限制：检查后的路径仍可变化，重新按原始路径打开会丢失身份绑定。

### 对标 2：curl

- 来源：curl/curl
- 固定版本：8.20.0
- 证据引用：[CURLOPT_MAXFILESIZE 的解压字节上限](https://curl.se/libcurl/c/CURLOPT_MAXFILESIZE.html#description)
- 证据等级：official-doc
- 许可证核验：[curl license](https://curl.se/docs/copyright.html)，仅核对传输限制。
- 借鉴点：同时检查预告大小与解码后的实际字节，在读取过程中阻止过量缓存。
- 不采用及原因：已有流式读取工具，无需引入新的传输依赖。
- 反面样本或已知限制：响应头可以缺失，压缩字节数也不能代表解压字节数。

### 备选方案与权衡

| 方案 | 核心收益 | 代价与风险 | 反例与失效边界 | 结论 |
| --- | --- | --- | --- | --- |
| 方案 A（基于现状最小改动）仅按字段格式过滤 | 改动较少 | 授权来源不可核实 | 合法形状的路径和错误码也可携带非预期内容 | 放弃 |
| 方案 B 在读写和调用边界校验 | 共用既有文件复制、网络和错误处理 | 需要覆盖多个入口的兼容性 | 来源无法验证时拒绝导入 | 采用 |

### 证伪条件与最小验证

- 推翻条件：发生越界读取、目录外写入、超限响应缓存、非预期请求、上游内容写日志或拒绝合法输入。
- 最小实验：对同一入口构造合法与拒绝样本，先验证基线，再运行相同测试与受影响插件套件。
- 原创与许可证声明：实现与测试自行编写，未复制第三方代码或资产。

## 回归验证

以下用例使用临时文件、隔离的 Host 和可控响应流。基线为 `7ad5ca551`。产品图片和媒体目录对照用例用 Node 模块加载钩子仅替换这两个模块的源码，保留相同输入。

### 生成物入库

- 输入范围：正常生成物、消失的源文件、存储路径上各级符号链接，包括配置根的上一级。
- 性质：提升只能从原存储目录打开普通文件并从已核对身份的描述符复制，失败时不新增资产或副本。
- 属性用例：`plugins/plugins/omnimux-assets/src/http-routes.test.js`
- 撤回后失败：基线运行 refuses an ancestor redirected，根的上级改向时未返回预期的 path-denied。
- 恢复后通过：同一请求被拒绝，库版本仍为 0，未创建副本目录。正常提升、重复提升和已打开文件的读取测试通过。

### 手动入库和替换文件

- 输入范围：字符串、path、real_path、目录、文件替换、重复和并发提交、不同会话、混合画布媒体和桌面选择。
- 性质：JSON 中的路径只用于匹配选择或登记记录。未匹配的请求不得写入资产、修改原名称或发出变更事件。
- 属性用例：`plugins/plugins/omnimux-assets/src/http-routes.test.js`
- 撤回后失败：基线运行 requires a user selection 和 rejects changed selections，未经选择和已被替换的文件均未返回 path-denied。
- 恢复后通过：同一组注册路由拒绝上述文件，合法选择可读出原内容，并发重放只成功一次。

创建和替换还覆盖同一文件被不同会话同时选择，以及替换文件期间的并发改名。候选版本首轮测试分别得到两次拒绝和重复名称创建成功，修复后各会话独立消费，重名请求得到 409。项目上传、素材导入、旧版索引和画布转存复用选择记录或已登记媒体校验。通过挂载后的 HTTP 入口联测，未选择的文件被拒绝，选中后文件字节一致，转存成功且重复提交失败。

### 网页响应上限

- 输入范围：成功和失败响应、超限的声明长度、较小的声明长度配合过量流数据、恰好达到 2 MiB、没有可读流。
- 性质：Hub 在读取时限制解压后的字节，超过上限取消读取。本地 HTML 读取保留截断逻辑，缺少流时不调用无界文本读取。
- 属性用例：`plugins/plugins/omnimux/src/reader/fetch.test.js`
- 撤回后失败：基线运行 caps declared 和 caps streamed，超限成功响应仍返回结果，超限错误响应按 502 分类。
- 恢复后通过：超限响应均按 payload-too-large 拒绝并取消读取。恰好达到上限的响应仍成功，Reader 与挂载入口测试通过。

### 媒体目录改向

- 输入范围：产品图和站点截图的受管目录、配置根自身及上级的别名、下载时替换目录。
- 性质：写入、修改权限和发布前需核对真实目录，拒绝时不在外部目录留下副本。
- 属性用例：`plugins/plugins/omnimux-products/src/ux-overhaul-products-security.test.js`
- 撤回后失败：基线运行 keeps media writes inside real directories，配置根经别名改向后实际返回非空媒体列表，预期为空。
- 恢复后通过：同一组改向输入被拒绝，外部目录保持为空且未触发下载，合法图片与截图存储通过。

### 公开网络端口

- 输入范围：标准 HTTP 和 HTTPS 端口、协议与端口不匹配、商品网页及商店链接的非标准端口、跳转目标。
- 性质：对每一个待请求 URL 按协议限制端口，在交给本地读取器或 Hub 前拒绝非法目标。
- 属性用例：`plugins/plugins/omnimux-products/src/link-importer.test.js`
- 撤回后失败：基线运行 nonstandard port，非标准端口请求没有按预期抛出 invalid-url。
- 恢复后通过：非法首跳没有下游调用，重定向只请求首跳，标准 443 端口仍可提取商品名。

### 延迟错误日志

- 输入范围：SocialData 和页面请求取消后的迟到错误，分别带系统错误码、自定义错误码、名称与消息。
- 性质：日志只保留可识别的错误分类，不回显上游自定义文本。
- 属性用例：`plugins/plugins/omnimux-products/src/http-routes.test.js`
- 撤回后失败：基线运行 recognized late SocialData，日志包含上游自定义字段，预期为 unknown。
- 恢复后通过：自定义字段均被替换，ECONNRESET 仍可诊断。页面读取的相邻错误路径也通过脱敏断言。

### 商品图片格式

- 输入范围：GIF、WebP、AVIF 标识每个固定字节及其高位翻转变体，另含 SVG、HTML 和扩展名不匹配的位图。
- 性质：仅按逐字节匹配的位图签名确定保存格式，声明类型不能替代字节检查。
- 属性用例：`plugins/plugins/omnimux-products/src/product-images.test.js`
- 撤回后失败：基线运行 requires exact bytes，GIF 首字节高位翻转后仍识别为 gif，预期为 null。
- 恢复后通过：各变体均未识别成相应位图，合法签名继续通过，原有 SVG 和 HTML 拒收用例保持通过。

## 旧标准变更

Reader 原用例在 assert.rejects 回调里返回仅实现 text() 的模拟对象，断言各 HTTP 状态对应的错误类型、重试标志和诊断消息。流式上限依赖真实的 Response.body，因此下列用例将响应夹具改为 Response.json，保留相同状态、内容和断言。新增空体 401 和超限响应来分别核对错误分类和提前取消读取。

- `plugins/plugins/omnimux/src/reader/fetch.test.js` :: `keeps generic 503 without channel evidence as omnimux-request-failed`
- `plugins/plugins/omnimux/src/reader/fetch.test.js` :: `maps 401 to needs-omnimux`
- `plugins/plugins/omnimux/src/reader/fetch.test.js` :: `maps 402 to quota-exceeded`
- `plugins/plugins/omnimux/src/reader/fetch.test.js` :: `maps 403 with quota evidence to quota-exceeded`
- `plugins/plugins/omnimux/src/reader/fetch.test.js` :: `maps 503 distributor no-channel evidence to retryable CHANNEL_UNAVAILABLE`
- `plugins/plugins/omnimux/src/reader/fetch.test.js` :: `maps JSON invalid_request to omnimux-invalid-request`
- `plugins/plugins/omnimux/src/reader/fetch.test.js` :: `maps non-quota 403 to needs-omnimux while preserving diagnostic message`
- `plugins/plugins/omnimux/src/reader/fetch.test.js` :: `sets status 401 and retryable false on 401 needs-omnimux`

画布通过 Host 的资产库服务转存时，原断言要求直接透传同一对象。现在需要显式标注画布来源，才能使转存应用受管文件检查。新断言同时检查所有原始输入字段和来源字段，并保留返回对象及懒加载的检查。

- `plugins/plugins/omnimux-workflow/src/workflow/library/libraryService.test.mjs` :: `library service resolves lazily and forwards reads and writes without HTTP`
