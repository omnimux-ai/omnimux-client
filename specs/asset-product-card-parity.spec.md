# 产品库卡片对齐本地资产

产品库与本地资产位于同一个资产中心。以本地标签页现有网格和共享 `MediaCard` 为视觉基准。产品库原有 112px 封面使用 `object-fit: cover`，在日常卡片宽度下会裁掉方图和竖图。每次轮询替换列表数据会触发卡片渲染，产品记录版本与本地文件存在状态分别变化。

## 验收

- 从资产中心打开产品库。卡片采用与本地相同的等高 16∶10 托盘、内边距、圆角和标题样式。方图、竖图和宽图等比居中，图像完整可见。
- 缺图与加载失败时用相同尺寸的托盘和回退图标，更新封面后可正常显示。点击卡片、选择、加入会话及打开编辑页的交互仍可各自触发。
- 封面允许浏览器延迟加载并异步解码。轮询继续检查磁盘上的封面，收到相同内容时保留现有列表。保存、删除和重新显示时的刷新优先于早先的轮询。
- 浏览器验证亮暗主题、窄屏、封面几何、选择和进入编辑的真实路径。使用实际产品状态路由验证轮询去重、变更回显，以及产品记录未变化时封面文件的移除和恢复。

## 旧标准变更

- `plugins/plugins/omnimux-assets/src/client/ProductsIntegration.test.js` :: `renders the product list through the products plugin single source of truth`
  原用例要求产品插件单独声明网格样式。现在断言产品 UI 继续由包级入口导出，并复用本地网格类与同一套托盘规则。
- `plugins/plugins/omnimux-assets/src/client/ProductsIntegration.test.js` :: `product cards omit the copy-cite actions row and keep only title and sub description`
  标题和副标题原来用专用元素。更新断言以验证共享卡片的标题类和副标题入口，同时保留无复制引用行的检查。
- `plugins/plugins/omnimux-assets/tests/e2e/product-cover-preview.spec.js` :: `资产中心产品库商品微卡封面图预览路径规范与图片渲染契约 (Issue #2338)`
  原断言匹配旧图片类。现在由 Chromium 测试验证实际封面地址、加载属性、原始比例和失败后的占位，预览路由契约继续单检。
- `plugins/plugins/omnimux-products/src/client/stage-data.test.js` :: `ProductGrid triggers onOpen on card click and onEmptyAction on empty button click`
  原用例测试自绘 article 和无处理函数时的空操作。更新为共享 MediaCard 接收正确回调，无处理函数时组件保持只读，真实点击由 Chromium 验证。
