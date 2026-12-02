---
title: "会话 Highlights 分享快照与去重 OG 卡片契约"
id: "contract-session-share-og"
type: "contract"
status: "living"
authority: "L1"
date: "2026-12-02"
---

# 会话 Highlights 分享快照与去重 OG 卡片契约

本契约定义 OmniMux 会话级产出物在右侧工作台画廊展示、脱敏静态导出与云端只读分享场景下的结构约束、安全边界与 Open Graph 元信息去重规范，并严格区分**当前已实现**与**规划中**能力。

## 能力边界总览

| 阶段与归属 | 状态 | 能力范围与单一真源 |
|---|---|---|
| 客户端脱敏快照与静态导出 (`plugins/plugins/omnimux-viewer/src/media-viewer/share-snapshot.js`) | **当前已实现** | `deduplicateHighlightAssets`、`buildSessionShareSnapshot` (`SessionShareSnapshotV1`)、`buildShareOgMeta`、`renderReadonlyShareHtml`、右侧画廊「导出分享页」按钮 |
| 服务端云端短链托管与在线 OG 卡片 (`omnimux-gateway`) | **规划中** | `POST /v1/shares`、`GET /share/:shareId`（SSR 只读页与动态 OG HTML）、`DELETE /v1/shares/:shareId`（撤销分享）与对象存储媒资持久化 |

> 本仓客户端不私自生成在线短链，也不触发任何模拟或伪造上传；「导出分享页」直接生成本地只读 HTML 文件供审阅、分发或后续接入云端托管网关。

## 当前已实现：客户端契约 (`SessionShareSnapshotV1`)

### 1. 资产去重规则 (`deduplicateHighlightAssets`)

- **状态过滤**：仅接纳已完成且具备非空产出路径的资产；剔除 `status === 'generating'` 与 `status === 'failed'` 占位项。
- **主键归并**：优先按 `canonicalKey`、其次标准化文件名 (`file:<basename>`)、最后去除查询与片段后的 URL 进行聚簇；同簇内保留含有效公网 URL、完整提示词与输入参考的最高信息度条目。

### 2. 强制脱敏与 URL 白名单

- **正文与标题脱敏 (`sanitizeShareText`)**：移除并替换为占位符的内容包括 `Bearer` 授权头、`sk-` / `pk-` / `npm_` / GitHub PAT 令牌、`OMNIMUX_API_KEY=` / `OMNIMUX_TOKEN=` / `_authToken=` 键值对、`/Users/...` / `/home/...` / Windows `Users` 本机路径以及 `localhost` / `127.0.0.1` / `192.168.*` / `10.*` 内网地址。
- **媒体 URL 白名单 (`sanitizePublicAssetUrl`)**：仅允许非私网公共 `https://` 链接进入 `url` 字段并剥离签名敏感查询参数；`file://`、`data:`、`blob:`、`http://`、`localhost` 与 `.local` / RFC1918 地址全部置空，同时标记 `localAssetOmitted: true`，只读 HTML 以占位文案替代死链。

### 3. 去重 OG 与 Twitter 卡片元数据 (`buildShareOgMeta`)

- **唯一主图选举**：从 `highlights` 中选取首张非空公开 `https://` 图像资产 URL；若仅有视频且提供公开 `posterUrl` 则复用之；缺失时允许回落到显式传入的公开 `fallbackImageUrl`。严禁写入本地路径或内联 `data:` URI。
- **严格按键去重**：所有 `property` (`og:type`、`og:title`、`og:description`、`og:url`、`og:image`) 与 `name` (`twitter:card`、`twitter:title`、`twitter:description`、`twitter:image`) 各自最多输出一条，消除多图重复注入 `og:image` 造成的社交卡片抓取冲突；标题与摘要禁止使用中点分隔符。

### 4. 只读静态 HTML 安全边界 (`renderReadonlyShareHtml`)

- 强制注入严格 CSP 元标签：`default-src 'none'; img-src https:; media-src https:; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'`。
- 所有标题、提示词、参数、参考标签与 URL 均执行 `&` `<` `>` `"` `'` HTML 实体转义，导出产物零 `<script>` 标签。

## 规划中：云端只读分享托管接口 (`omnimux-gateway`)

以下能力归属服务端仓库 `omnimux-gateway`，待网关侧立项实施后对接：

1. **发布分享 (`POST /v1/shares`)**：接收经客户端预览确认的 `SessionShareSnapshotV1`，校验鉴权并将仍为本机缓存的引用资产转存至服务端受控对象存储后签发短链 `shareId`。
2. **只读渲染与爬虫响应 (`GET /share/:shareId`)**：针对浏览器返回交互式只读画廊，针对社交爬虫在 HTML `<head>` 直出由 `buildShareOgMeta` 同源规则生成的去重 OG 元标签。
3. **撤销与过期治理 (`DELETE /v1/shares/:shareId`)**：支持创作者随时撤销公开访问并配置默认过期时间与访问频率限制。
